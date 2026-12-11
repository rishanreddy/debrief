import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { analysisApi } from '../services/analysis';
import { useAIActions, useAIDefault } from '../hooks/useAI';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { Alert, AlertDescription, AlertTitle } from './ui/alert';
import { ErrorNotice } from './ErrorNotice';
import { SHARING } from './ReviewSetup';
import { AIConnect } from './ai/AIConnect';
import { AIConnected, SavedConnections } from './ai/AIConnected';

export function AISettings({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [parameters, setParameters] = useSearchParams();
  const returnFocus = useRef<HTMLElement | null>(null);
  const actions = useAIActions();
  const ai = useAIDefault();
  const [adding, setAdding] = useState(false);
  const accounts = useQuery({ queryKey: ['ai-connections'], queryFn: ({ signal }) => analysisApi.connections(signal), enabled: open });
  const signInStatus = parameters.get('ai_status');
  const connected = ai.data?.state === 'ready';
  const needsPermission = ai.data?.state === 'needs_permission' && Boolean(ai.data.connection);
  // Another sign-in for the same ChatGPT account reuses its registration.
  const renew = ai.data?.connection?.provider === 'chatgpt_plan' && ai.data.state === 'needs_sign_in' ? ai.data.connection : null;
  const picking = !ai.isPending && ((!connected && !needsPermission) || adding);
  function changeOpen(value: boolean) {
    if (!value) {
      actions.signIn.reset(); actions.openRouter.reset(); actions.local.reset(); setAdding(false);
      if (parameters.has('ai_status') || parameters.get('ai') === 'settings') setParameters(previous => { const next = new URLSearchParams(previous); if (!next.has('view')) next.set('view', 'logs'); next.delete('ai_status'); if (next.get('ai') === 'settings') next.delete('ai'); return next; }, { replace: true });
    }
    onOpenChange(value);
  }
  return <Dialog open={open} onOpenChange={changeOpen}><DialogContent className="settings-dialog ai-settings-dialog"
    onOpenAutoFocus={() => { if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) returnFocus.current = document.activeElement; }}
    onCloseAutoFocus={event => { event.preventDefault(); if (returnFocus.current?.isConnected) returnFocus.current.focus(); else document.querySelector<HTMLButtonElement>('.header-ai')?.focus(); }}>
    <DialogHeader><DialogTitle>Connect AI</DialogTitle><DialogDescription>{connected && !adding ? 'New logs use this connection automatically.' : 'Debrief uses AI to explain what went wrong in your log and where to look on the robot.'}</DialogDescription></DialogHeader>
    <div className="settings-body flex flex-col gap-4 pt-1">
      {(signInStatus === 'cancelled' || signInStatus === 'failed') && <Alert><AlertTitle>{signInStatus === 'cancelled' ? 'Sign-in was cancelled' : 'Sign-in could not finish'}</AlertTitle><AlertDescription>Try again, or choose another way to connect. Your files and setup progress are saved.</AlertDescription></Alert>}
      {ai.isPending && <p className="text-[0.9375rem] text-muted-foreground" role="status">Checking your connection...</p>}
      {connected && !adding && ai.data && <AIConnected ai={ai.data} accounts={accounts.data} onDone={() => changeOpen(false)} onAddAnother={() => setAdding(true)} />}
      {needsPermission && !adding && ai.data?.connection && <section className="flex flex-col gap-3"><h3 className="text-lg font-semibold">{ai.data.connection.name} is connected</h3><p className="text-sm text-muted-foreground">{SHARING}</p>
        <div><Button disabled={actions.allow.isPending} onClick={() => { if (ai.data?.connection) actions.allow.mutate(ai.data.connection.id, { onSuccess: () => changeOpen(false) }); }}>Allow AI review</Button></div></section>}
      {!connected && !needsPermission && ai.data?.state !== 'needs_connection' && ai.data?.message && <p className="text-[0.9375rem] text-muted-foreground" role="status">{ai.data.message}</p>}
      {picking && <AIConnect renew={renew} onConnected={() => changeOpen(false)} />}
      {adding && <div><Button variant="ghost" size="sm" className="-ml-2" onClick={() => setAdding(false)}>Keep the current AI</Button></div>}
      {!connected && accounts.data && <SavedConnections accounts={accounts.data} />}
      {accounts.error && <ErrorNotice error={accounts.error} title="Saved connections could not be loaded" onRetry={() => { void accounts.refetch(); }} />}
      {ai.error && <ErrorNotice error={ai.error} title="AI settings could not be loaded" onRetry={() => { void ai.refetch(); }} />}
      {[actions.allow.error].map((error, index) => error && <ErrorNotice key={index} error={error} />)}
    </div>
  </DialogContent></Dialog>;
}
