import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { analysisApi } from '../services/analysis';
import { useAIActions, useAIDefault } from '../hooks/useAI';
import { Button } from './ui/button';
import { Alert, AlertDescription, AlertTitle } from './ui/alert';
import { ErrorNotice } from './ErrorNotice';
import { SHARING } from './ReviewSetup';
import { AIConnect } from './ai/AIConnect';
import { AIConnected, SavedConnections } from './ai/AIConnected';

/**
 * Connecting, checking, and changing the AI that reviews logs. It sits in Settings and in the first-run
 * guide, so it carries no frame of its own. `onDone` is given only where there is somewhere to go back to.
 */
export function AIPanel({ onConnected, onDone }: { onConnected?: () => void; onDone?: () => void }) {
  const [parameters] = useSearchParams();
  const actions = useAIActions();
  const ai = useAIDefault();
  const [addingFor, setAddingFor] = useState<string | null>(null);
  const accounts = useQuery({ queryKey: ['ai-connections'], queryFn: ({ signal }) => analysisApi.connections(signal) });
  const signInStatus = parameters.get('ai_status');
  const connected = ai.data?.state === 'ready';
  const adding = addingFor !== null && addingFor === ai.data?.connection?.id;
  const needsPermission = ai.data?.state === 'needs_permission' && Boolean(ai.data.connection);
  // Another sign-in for the same ChatGPT account reuses its registration.
  const renew = ai.data?.connection?.provider === 'chatgpt_plan' && ai.data.state === 'needs_sign_in' ? ai.data.connection : null;
  const picking = !ai.isPending && ((!connected && !needsPermission) || adding);
  function finished() { actions.signIn.reset(); actions.openRouter.reset(); actions.local.reset(); setAddingFor(null); onConnected?.(); }
  return <div className="flex flex-col gap-4">
    {(signInStatus === 'cancelled' || signInStatus === 'failed') && <Alert><AlertTitle>{signInStatus === 'cancelled' ? 'Sign-in was cancelled' : 'Sign-in could not finish'}</AlertTitle><AlertDescription>Try again, or choose another way to connect. Your files and setup progress are saved.</AlertDescription></Alert>}
    {ai.isPending && <p className="text-[0.9375rem] text-muted-foreground" role="status">Checking your connection...</p>}
    {connected && !adding && ai.data && <AIConnected ai={ai.data} accounts={accounts.data} onDone={onDone} onAddAnother={() => setAddingFor(ai.data.connection?.id ?? null)} />}
    {needsPermission && !adding && ai.data?.connection && <section className="flex flex-col gap-3"><h3 className="text-lg font-semibold">{ai.data.connection.name} is connected</h3><p className="text-sm text-muted-foreground">{SHARING}</p>
      <div><Button disabled={actions.allow.isPending} onClick={() => { if (ai.data?.connection) actions.allow.mutate(ai.data.connection.id, { onSuccess: finished }); }}>Allow AI review</Button></div></section>}
    {ai.data?.state === 'unavailable' && <div role="alert" className="flex flex-col items-start gap-3 text-[0.9375rem]"><p>{ai.data.message}</p><Button variant="outline" onClick={() => { void ai.refetch(); }}>Try again</Button></div>}
    {!connected && !needsPermission && ai.data?.state !== 'needs_connection' && ai.data?.state !== 'unavailable' && ai.data?.message && <p className="text-[0.9375rem] text-muted-foreground" role="status">{ai.data.message}</p>}
    {picking && <AIConnect renew={renew} onConnected={finished} />}
    {adding && <div><Button variant="ghost" size="sm" className="-ml-2" onClick={() => setAddingFor(null)}>Keep the current AI</Button></div>}
    {!connected && accounts.data && <SavedConnections accounts={accounts.data} />}
    {accounts.error && <ErrorNotice error={accounts.error} title="Saved connections could not be loaded" onRetry={() => { void accounts.refetch(); }} />}
    {ai.error && <ErrorNotice error={ai.error} title="AI settings could not be loaded" onRetry={() => { void ai.refetch(); }} />}
    {[actions.allow.error].map((error, index) => error && <ErrorNotice key={index} error={error} />)}
  </div>;
}
