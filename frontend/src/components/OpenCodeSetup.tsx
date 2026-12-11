import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Check, CircleAlert, Copy, LoaderCircle } from 'lucide-react';
import { analysisApi } from '../services/analysis';
import { useAIActions } from '../hooks/useAI';
import { SHARING } from './ReviewSetup';
import { ErrorNotice } from './ErrorNotice';
import { Button } from './ui/button';
import { Field, FieldDescription, FieldLabel } from './ui/field';
import { NativeSelect, NativeSelectOption } from './ui/native-select';
import type { OpenCodeAccountCheck } from '../types/analysis';

const WINDOWS = typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent) && !/darwin/i.test(navigator.userAgent);
const INSTALL = WINDOWS ? 'npm install -g opencode-ai' : 'curl -fsSL https://opencode.ai/install | bash';
const SIGN_IN = 'opencode auth login';
const TERMINAL = WINDOWS ? 'Open PowerShell from the Start menu' : 'Open the Terminal app';

/** A command to paste into a terminal. Copying is the only thing it does. */
function Command({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');
  async function copy() {
    try { await navigator.clipboard.writeText(value); setCopied('copied'); }
    catch { setCopied('failed'); }
  }
  return <div className="flex flex-col gap-1.5">
    <div className="flex flex-wrap items-center gap-2">
      <code className="min-w-0 flex-1 overflow-x-auto rounded-md border bg-muted px-3 py-2 whitespace-nowrap">{value}</code>
      <Button variant="outline" size="sm" aria-label={`Copy ${label}`} onClick={() => { void copy(); }}><Copy data-icon="inline-start" />Copy</Button>
    </div>
    {copied !== 'idle' && <span role="status" className="text-sm text-muted-foreground">{copied === 'copied' ? 'Copied. Paste it into the terminal and press Enter.' : 'Copying was blocked. Select the command and copy it.'}</span>}
  </div>;
}

function Step({ number, title, state, children }: { number: number; title: string; state: 'done' | 'current' | 'waiting'; children?: ReactNode }) {
  return <li className="flex gap-3" data-state={state} aria-current={state === 'current' ? 'step' : undefined}>
    <span aria-hidden="true" className={`mt-0.5 grid size-7 flex-none place-items-center rounded-full border-2 text-sm font-semibold ${state === 'done' ? 'border-success bg-success text-card'
      : state === 'current' ? 'border-primary bg-primary text-primary-foreground' : 'border-border-strong bg-card text-muted-foreground'}`}>{state === 'done' ? <Check className="size-4" /> : number}</span>
    <div className="flex min-w-0 flex-1 flex-col gap-2.5 pb-1">
      <h4 className={state === 'waiting' ? 'text-muted-foreground' : undefined}>{title}{state === 'done' && <span className="sr-only"> (done)</span>}</h4>
      {children}
    </div>
  </li>;
}

/** Which of the person's signed-in accounts can answer, and why the others cannot. */
function AccountResults({ results, pending, onUse, onAgain, using }: { results: OpenCodeAccountCheck[] | undefined; pending: boolean; onUse: (model: string) => void; onAgain: () => void; using: boolean }) {
  return <section aria-label="Which accounts work" className="flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-3.5">
    {pending ? <p role="status" className="flex items-center gap-2 text-[0.9375rem]"><LoaderCircle className="size-4 animate-spin" aria-hidden="true" />Trying each account you signed in to...</p>
      : <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-medium">What each account did</p>
        <Button variant="ghost" size="sm" disabled={using} onClick={onAgain}>Check again</Button></div>}
    {results && <ul className="flex flex-col divide-y divide-border">{results.map(item => <li key={item.provider_id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5 first:pt-0 last:pb-0">
      <div className="flex min-w-0 flex-1 basis-56 gap-2.5">
        {item.ok ? <Check aria-hidden="true" className="mt-0.5 size-4 flex-none text-success-ink" /> : <CircleAlert aria-hidden="true" className="mt-0.5 size-4 flex-none text-destructive-ink" />}
        <div className="min-w-0"><strong className="break-words">{item.provider_name}</strong>
          <p className="text-sm text-muted-foreground">{item.ok ? `Works. Answered with ${item.model_name}.` : item.problem}</p></div>
      </div>
      {item.ok && <Button size="sm" disabled={using} aria-label={`Use ${item.model_name}`} onClick={() => onUse(item.model_id)}>Use this</Button>}
    </li>)}</ul>}
    <p className="text-sm text-muted-foreground">Each account got one tiny test message. No log or robot data was sent.</p>
  </section>;
}

/**
 * Guides a person through the one AI route Debrief sets up for them: install OpenCode, sign in to
 * a provider inside it, then choose a model. Debrief tries the model once before using it.
 */
export function OpenCodeSetup({ onDone }: { onDone?: () => void }) {
  const actions = useAIActions();
  const status = useQuery({ queryKey: ['opencode'], queryFn: ({ signal }) => analysisApi.openCode(signal), staleTime: 0,
    // While a person is working in the terminal, this page notices by itself when a step is finished.
    refetchInterval: query => !query.state.data?.installed || !query.state.data.models.length ? 4000 : false });
  const data = status.data;
  const models = data?.models ?? [];
  const saved = data?.connection?.state === 'connected' ? data.connection.preferred_model : null;
  const [chosen, setChosen] = useState<string | null>(null);
  const model = models.some(item => item.id === chosen) ? chosen : models.some(item => item.id === saved) ? saved : models[0]?.id ?? null;
  // Every account gets one tiny test message once the person reaches this step, and again after a failure,
  // so a model that cannot answer is not what they find out about first. No log is sent.
  const check = useMutation({ mutationFn: analysisApi.checkOpenCode });
  const use = useMutation({ mutationFn: (id: string) => analysisApi.useOpenCode({ model_id: id, allow_review: true }),
    onSuccess: result => { actions.accept(result); void status.refetch(); onDone?.(); },
    onError: () => { check.mutate(); } });
  function choose(id: string) { setChosen(id); use.reset(); }
  const installed = Boolean(data?.installed);
  const signedIn = installed && models.length > 0;
  const { mutate: runCheck, isIdle: checkIdle, data: checked } = check;
  useEffect(() => { if (signedIn && !saved && checkIdle) runCheck(); }, [signedIn, saved, checkIdle, runCheck]);
  // Start from an account that answered, unless the person already chose something.
  useEffect(() => {
    const working = checked?.find(item => item.ok);
    if (working && !saved) setChosen(current => current ?? working.model_id);
  }, [checked, saved]);
  // OpenCode's own free models need no account, but they stop without notice when a daily limit is reached.
  const onlyFree = signedIn && data?.providers.every(item => item.id === 'opencode');
  const checking = status.isFetching ? 'Checking...' : 'Check again';
  return <section className="flex w-full min-w-0 flex-col gap-4" aria-label="Set up OpenCode">
    <p className="text-[0.9375rem] text-muted-foreground">Debrief uses OpenCode, a free program on this computer, to reach the AI account you already have. Three steps, done once.</p>
    {status.isPending && <p role="status" className="flex items-center gap-2 text-[0.9375rem] text-muted-foreground"><LoaderCircle className="size-4 animate-spin" aria-hidden="true" />Looking for OpenCode on this computer...</p>}
    {status.error && <ErrorNotice error={status.error} title="OpenCode could not be checked" onRetry={() => { void status.refetch(); }} />}
    {data && <ol className="flex flex-col gap-5">
      <Step number={1} title="Install OpenCode" state={installed ? 'done' : 'current'}>
        {installed ? <p className="text-[0.9375rem] text-muted-foreground">OpenCode{data.version ? ` ${data.version}` : ''} is installed.</p> : <>
          <p className="text-[0.9375rem]">{TERMINAL}, paste this command, and press Enter. Come back here when it finishes.</p>
          <Command value={INSTALL} label="install command" />
          <p className="text-sm text-muted-foreground">Debrief never installs it for you. Other ways to install are in the <a className="underline" href="https://opencode.ai/docs/#install" target="_blank" rel="noreferrer">OpenCode install guide</a>.</p>
          <div><Button variant="outline" size="sm" disabled={status.isFetching} onClick={() => { void status.refetch(); }}>{checking}</Button></div>
        </>}
      </Step>
      <Step number={2} title="Sign in to an AI provider" state={signedIn ? 'done' : installed ? 'current' : 'waiting'}>
        {signedIn && <p className="text-[0.9375rem] text-muted-foreground">Ready in OpenCode: {data.providers.map(item => item.name).join(', ')}.</p>}
        {installed && (!signedIn || onlyFree) && <>
          <p className="text-[0.9375rem]">{onlyFree ? 'OpenCode’s free models have a small daily limit. For dependable reviews, sign in to an account you have, such as ChatGPT, GitHub Copilot, Claude, or Gemini:'
            : 'In the terminal, run this command. Choose the account you have, such as ChatGPT, GitHub Copilot, Claude, or Gemini, and follow its sign-in.'}</p>
          <Command value={SIGN_IN} label="sign-in command" />
          {data.problem && <p role="alert" className="text-sm text-destructive-ink">{data.problem}</p>}
          <div><Button variant="outline" size="sm" disabled={status.isFetching} onClick={() => { void status.refetch(); }}>{checking}</Button></div>
        </>}
      </Step>
      <Step number={3} title="Choose a model" state={signedIn ? 'current' : 'waiting'}>
        {signedIn && model && <>
          <Field><FieldLabel htmlFor="opencode-model">Model for reviewing logs</FieldLabel>
            <NativeSelect id="opencode-model" value={model} disabled={use.isPending} onChange={event => choose(event.target.value)}>
              {models.map(item => <NativeSelectOption key={item.id} value={item.id}>{item.name}</NativeSelectOption>)}</NativeSelect>
            <FieldDescription>The list comes from the accounts in your OpenCode. You can change it later in AI setup.</FieldDescription></Field>
          <p className="log-hint sharing-notice">{SHARING} OpenCode passes them to the provider behind the model you choose. Debrief’s OpenCode agent cannot read files or run commands.</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2"><Button disabled={use.isPending} onClick={() => use.mutate(model)}>{use.isPending ? 'Testing this model...' : 'Test and use this model'}</Button></div>
          {use.isPending && <p role="status" className="text-sm text-muted-foreground">Asking the model for a one-word reply. This can take a minute.</p>}
          {use.error && <ErrorNotice error={use.error} title="This model could not be used" />}
          {(check.isPending || check.data) && <AccountResults results={check.data} pending={check.isPending} using={use.isPending} onAgain={() => check.mutate()} onUse={id => { setChosen(id); use.reset(); use.mutate(id); }} />}
          {check.error && <ErrorNotice error={check.error} title="The accounts could not be checked" />}
        </>}
      </Step>
    </ol>}
  </section>;
}
