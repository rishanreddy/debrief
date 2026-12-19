import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ExternalLink } from 'lucide-react';
import { analysisApi } from '../../services/analysis';
import { useAIActions } from '../../hooks/useAI';
import { providerNames } from '../../lib/aiProviders';
import type { AIConnection, AIDefault } from '../../types/analysis';
import { SHARING } from '../ReviewSetup';
import { ErrorNotice } from '../ErrorNotice';
import { Button } from '../ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '../ui/field';
import { NativeSelect, NativeSelectOption } from '../ui/native-select';

const USAGE: Record<string, string> = {
  local: 'On this computer',
  chatgpt_plan: 'Your ChatGPT plan’s limits',
  opencode: 'The account you signed in to inside OpenCode',
  openrouter: 'Your OpenRouter credit',
};

/** What reviews logs now. Debrief chooses it, so this only matters to someone who wants another. */
function ReviewChoice({ ai, accounts }: { ai: AIDefault; accounts: AIConnection[] }) {
  const actions = useAIActions();
  const connection = ai.connection;
  const usable = accounts.filter(item => item.state === 'connected');
  const models = useQuery({ queryKey: ['ai-models', connection?.id], enabled: Boolean(connection), queryFn: ({ signal }) => {
    if (!connection) throw new Error('Choose a connection.');
    return analysisApi.models(connection.id, signal);
  } });
  if (!connection) return null;
  return <FieldGroup className="mt-3 gap-4">
    {usable.length > 1 && <Field><FieldLabel htmlFor="review-connection">AI connection</FieldLabel><NativeSelect id="review-connection" value={connection.id} disabled={actions.choose.isPending}
      onChange={event => actions.choose.mutate({ connection_id: event.target.value })}>
      {usable.map(item => <NativeSelectOption key={item.id} value={item.id}>{item.name}{item.account_label ? ` · ${item.account_label}` : ''}</NativeSelectOption>)}</NativeSelect></Field>}
    <Field><FieldLabel htmlFor="review-model">Model</FieldLabel><NativeSelect id="review-model" value={ai.model_id ?? ''} disabled={models.isPending || actions.choose.isPending || !models.data?.length}
      onChange={event => actions.choose.mutate({ connection_id: connection.id, model_id: event.target.value })}>
      {models.isPending && <NativeSelectOption value="">Loading models...</NativeSelectOption>}
      {models.data?.map((item, index) => <NativeSelectOption value={item.id} key={item.id}>{item.name}{index === 0 ? ' (recommended)' : ''}</NativeSelectOption>)}</NativeSelect>
      <FieldDescription>Your choice is remembered. Changing a model does not start another review.</FieldDescription>
      <div><Button variant="ghost" size="sm" disabled={models.isFetching} onClick={() => { void models.refetch(); }}>{models.isFetching ? 'Refreshing models...' : 'Refresh models'}</Button></div></Field>
    {models.error && <ErrorNotice error={models.error} title="Models could not be loaded" onRetry={() => { void models.refetch(); }} />}
    {actions.choose.error && <ErrorNotice error={actions.choose.error} />}
  </FieldGroup>;
}

/** Saved connections that can be signed in again or disconnected. Nothing here is needed day to day. */
export function SavedConnections({ accounts }: { accounts: AIConnection[] }) {
  const client = useQueryClient();
  const actions = useAIActions();
  const disconnect = useMutation({ mutationFn: analysisApi.disconnect, onSuccess: () => {
    void client.invalidateQueries({ queryKey: ['ai-connections'] }); void client.invalidateQueries({ queryKey: ['ai-default'] });
  } });
  // A disconnected key or local server has nothing left to manage. A ChatGPT sign-in can be renewed.
  const saved = accounts.filter(item => item.state !== 'signed_out' || item.provider === 'chatgpt_plan');
  if (!saved.length) return null;
  return <details className="ai-model-settings"><summary>Manage saved connections</summary>
    <ul className="mt-2 flex flex-col divide-y divide-border">{saved.map(account => <li className="flex flex-wrap items-center justify-between gap-3 py-3" key={account.id}>
      <div className="min-w-0"><strong className="break-words text-foreground">{account.name}</strong>
        <p className="text-sm">{account.account_label ?? providerNames[account.provider]} · {account.state === 'connected' ? account.provider === 'chatgpt_plan' ? 'Signed in' : 'Connection saved' : account.state === 'plan_disabled' ? 'Plan usage not enabled' : 'Reconnect to use AI'}</p></div>
      <div className="flex flex-wrap gap-2">{account.provider === 'chatgpt_plan' && <Button variant="outline" size="sm" disabled={actions.signIn.isPending} onClick={() => actions.signIn.mutate(account.id)}>Reconnect</Button>}
        {account.state !== 'signed_out' && <Button variant="ghost" size="sm" onClick={() => disconnect.mutate(account.id)} disabled={disconnect.isPending}>Disconnect</Button>}</div>
    </li>)}</ul>
    {disconnect.data && <p role="status" className="mt-2 text-sm">{disconnect.data.message}</p>}
    {[disconnect.error, actions.signIn.error].map((error, index) => error && <ErrorNotice key={index} error={error} />)}
  </details>;
}

/** The calm view when AI already works: what is in use, and quiet ways to change it. */
export function AIConnected({ ai, accounts, onDone, onAddAnother }: { ai: AIDefault; accounts: AIConnection[] | undefined; onDone?: () => void; onAddAnother: () => void }) {
  const connection = ai.connection;
  if (!connection) return null;
  return <section aria-label="Connected AI" className="flex flex-col gap-4">
    <div className="flex items-start gap-3">
      <span aria-hidden="true" className="grid size-10 flex-none place-items-center rounded-full bg-success-soft text-success-ink"><Check className="size-5" /></span>
      <div className="flex min-h-10 min-w-0 items-center"><h3 className="text-lg font-semibold break-words">{connection.name}</h3></div>
    </div>
    <dl className="connection-summary"><div><dt>Model</dt><dd>{ai.model_id}</dd></div><div><dt>Usage</dt><dd>{USAGE[connection.usage_source] ?? USAGE[connection.provider] ?? 'Your provider’s API billing'}</dd></div></dl>
    <p className="text-sm text-muted-foreground">{connection.usage_source === 'local' ? 'Nothing is sent to an outside provider.' : SHARING}</p>
    {connection.usage_source === 'chatgpt_plan' && <a className="inline-flex w-fit items-center gap-1 text-sm underline" href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">Manage ChatGPT usage<ExternalLink aria-hidden="true" className="size-3.5" /></a>}
    <div className="flex flex-wrap gap-2">{onDone && <Button onClick={onDone}>Done</Button>}<Button variant="outline" onClick={onAddAnother}>Connect another AI</Button></div>
    {accounts && <details className="ai-model-settings"><summary>Change model or account</summary><ReviewChoice ai={ai} accounts={accounts} /></details>}
    {accounts && <SavedConnections accounts={accounts} />}
  </section>;
}
