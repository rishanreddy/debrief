import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronRight, ExternalLink, KeyRound, Laptop, MessageCircle, Route, SquareTerminal, type LucideIcon } from 'lucide-react';
import { useAIActions } from '../../hooks/useAI';
import type { KeyProvider } from '../../lib/aiProviders';
import type { AIConnection } from '../../types/analysis';
import { SHARING } from '../ReviewSetup';
import { ErrorNotice } from '../ErrorNotice';
import { OpenCodeSetup } from '../OpenCodeSetup';
import { Button } from '../ui/button';
import { KeyForm } from './KeyForm';

type Method = 'opencode' | 'chatgpt' | 'openrouter' | 'key' | 'local';

/** In the order they are offered. Each says in plain words what the person needs to have. */
const METHODS: { id: Method; title: string; text: string; icon: LucideIcon; badge?: string }[] = [
  { id: 'opencode', title: 'OpenCode', text: 'Use ChatGPT, GitHub Copilot, Claude, or Gemini accounts you already have. Needs a one-time install.', icon: SquareTerminal, badge: 'Recommended' },
  { id: 'chatgpt', title: 'ChatGPT', text: 'Sign in with your ChatGPT account. No key needed.', icon: MessageCircle },
  { id: 'openrouter', title: 'OpenRouter', text: 'One sign-in for many AI models, including free ones.', icon: Route },
  { id: 'key', title: 'API key', text: 'Paste a key from OpenAI, Claude, Google, or another service.', icon: KeyRound },
  { id: 'local', title: 'This computer', text: 'Free and private with Ollama. Nothing leaves this computer.', icon: Laptop },
];
const TITLES: Record<Method, string> = { opencode: 'Connect with OpenCode', chatgpt: 'Connect with ChatGPT', openrouter: 'Connect with OpenRouter', key: 'Connect with an API key', local: 'Use AI on this computer' };

function Choice({ method, onChoose, featured = false }: { method: (typeof METHODS)[number]; onChoose: () => void; featured?: boolean }) {
  const Icon = method.icon;
  return <li><button type="button" data-method={method.id} onClick={onChoose}
    className={`group flex w-full min-w-0 items-center gap-3 text-left outline-none transition-colors duration-150 focus-visible:ring-[3px] focus-visible:ring-ring/30 ${featured
      ? 'rounded-xl border border-primary/40 bg-primary-soft px-4 py-4 hover:border-primary'
      : 'rounded-md px-2 py-3 hover:bg-muted'}`}>
    <Icon aria-hidden="true" className="size-5 flex-none self-start mt-0.5 text-muted-foreground" />
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="flex items-baseline gap-2 font-semibold text-foreground">{method.title}{method.badge && <span className="text-sm font-normal text-muted-foreground">{method.badge}</span>}</span>
      <span className="text-sm leading-snug text-muted-foreground">{method.text}</span>
    </span>
    <ChevronRight aria-hidden="true" className="size-4 flex-none text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5" />
  </button></li>;
}

/** One method, one screen, and a way back. The heading takes focus so a screen reader hears the change. */
function Page({ title, onBack, children }: { title: string; onBack: () => void; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  return <section aria-labelledby="ai-method-title" className="flex min-w-0 flex-col gap-4 duration-200 animate-in slide-in-from-right-3">
    <div><Button variant="ghost" size="sm" className="-ml-2" onClick={onBack}><ArrowLeft data-icon="inline-start" />All options</Button></div>
    <h3 id="ai-method-title" ref={heading} tabIndex={-1} className="text-lg font-semibold outline-none">{title}</h3>
    {children}
  </section>;
}

/** Browser sign-in that leaves this page. The sharing notice sits beside the button as the person's permission. */
function SignIn({ intro, action, pending, label, busy, error, extra }: { intro: string; action: () => void; pending: boolean; label: string; busy: string; error: Error | null; extra?: ReactNode }) {
  return <div className="flex flex-col gap-4">
    <p className="text-[0.9375rem] text-muted-foreground">{intro}</p>
    <p className="text-sm text-muted-foreground">{SHARING}</p>
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2"><Button disabled={pending} onClick={action}>{pending ? busy : label}</Button>{extra}</div>
    {error && <ErrorNotice error={error} title="Sign-in could not start" />}
  </div>;
}

/** Everything someone needs to connect an AI, from a short list down to the one thing to do. */
export function AIConnect({ onConnected, renew = null, intro = true, className }: { onConnected?: () => void; renew?: AIConnection | null; intro?: boolean; className?: string }) {
  const actions = useAIActions();
  const [method, setMethod] = useState<Method | null>(null);
  const [keyProvider, setKeyProvider] = useState<KeyProvider>('openai');
  const returned = useRef<Method | null>(null);
  // One way is suggested. The others wait behind a single quiet row, so the first screen is one decision.
  const [others, setOthers] = useState(false);
  const done = () => onConnected?.();
  function back() { actions.signIn.reset(); actions.openRouter.reset(); actions.local.reset(); returned.current = method; if (method && method !== 'opencode') setOthers(true); setMethod(null); }
  // Going back lands on the choice that was open, so a keyboard user does not start over.
  useEffect(() => {
    if (method === null && returned.current) { document.querySelector<HTMLElement>(`[data-method="${returned.current}"]`)?.focus(); returned.current = null; }
  }, [method]);
  if (!method) {
    const [first, ...rest] = METHODS;
    return <section aria-label="Choose how to connect" className={`flex min-w-0 flex-col gap-4 ${className ?? ''}`}>
      {intro && <p className="text-[0.9375rem] text-muted-foreground">Pick whichever you already have. You can change it later.</p>}
      <ul>{first && <Choice method={first} featured onChoose={() => setMethod(first.id)} />}</ul>
      <details className="group/others" open={others} onToggle={event => setOthers(event.currentTarget.open)}>
        <summary className="cursor-pointer rounded-md py-2 text-sm font-medium text-muted-foreground hover:text-foreground">Other ways to connect</summary>
        <ul className="mt-2 flex flex-col divide-y divide-border border-y border-border">{rest.map(item => <Choice key={item.id} method={item} onChoose={() => setMethod(item.id)} />)}</ul>
      </details>
    </section>;
  }
  return <div className={className}>
    {method === 'opencode' && <Page title={TITLES.opencode} onBack={back}><OpenCodeSetup onDone={done} /></Page>}
    {method === 'chatgpt' && <Page title={TITLES.chatgpt} onBack={back}>
      <SignIn intro={renew ? `Sign in to ${renew.name} again to keep reviewing logs. Your usage counts toward your ChatGPT plan.` : 'Sign in with the ChatGPT account you already use. Reviews count toward your plan’s usage, and no key is needed.'}
        label="Continue with ChatGPT" busy="Opening sign-in..." pending={actions.signIn.isPending} error={actions.signIn.error}
        action={() => actions.signIn.mutate(renew?.provider === 'chatgpt_plan' ? renew.id : null)}
        extra={<a className="inline-flex items-center gap-1 text-sm underline" href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">Manage ChatGPT usage<ExternalLink aria-hidden="true" className="size-3.5" /></a>} />
    </Page>}
    {method === 'openrouter' && <Page title={TITLES.openrouter} onBack={back}>
      <SignIn intro="OpenRouter is one account that reaches many AI models, some of them free. You will approve Debrief on openrouter.ai, then come straight back here. No key to copy."
        label="Continue with OpenRouter" busy="Opening OpenRouter..." pending={actions.openRouter.isPending} error={actions.openRouter.error}
        action={() => actions.openRouter.mutate()}
        extra={<Button variant="link" className="h-auto p-0" onClick={() => { actions.openRouter.reset(); setKeyProvider('openrouter'); setMethod('key'); }}>I already have an OpenRouter key</Button>} />
    </Page>}
    {method === 'key' && <Page title={TITLES.key} onBack={back}><KeyForm provider={keyProvider} onProvider={setKeyProvider} onConnected={done} /></Page>}
    {method === 'local' && <Page title={TITLES.local} onBack={back}>
      <div className="flex flex-col gap-4">
        <p className="text-[0.9375rem] text-muted-foreground">Ollama runs an AI model on this computer, so it is free and nothing is sent anywhere. It needs Ollama installed with at least one model.</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2"><Button disabled={actions.local.isPending} onClick={() => actions.local.mutate(undefined, { onSuccess: done })}>{actions.local.isPending ? 'Looking for Ollama...' : 'Use Ollama on this computer'}</Button>
          <a className="inline-flex items-center gap-1 text-sm underline" href="https://ollama.com/download" target="_blank" rel="noreferrer">Get Ollama<ExternalLink aria-hidden="true" className="size-3.5" /></a></div>
        {actions.local.error && <ErrorNotice error={actions.local.error} title="Ollama was not ready" />}
      </div>
    </Page>}
  </div>;
}
