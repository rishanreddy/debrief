import { useState, type FormEvent } from 'react';
import { ArrowUp, Square } from 'lucide-react';
import { useAskAgent, type ShownPart } from '../hooks/useAskAgent';
import { Button } from './ui/button';
import { Input } from './ui/input';

/** A quiet question line under a finding. Answers name parts, which light up on the robot. */
export function AskAboutIssue({ sessionId, reportId, findingId, aiName, onShow }: {
  sessionId: string; reportId: string; findingId: string; aiName: string | null; onShow: (part: ShownPart) => void;
}) {
  const { conversation, busy, error, ask, stop } = useAskAgent(sessionId, reportId, findingId, onShow);
  const [draft, setDraft] = useState('');
  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !draft.trim()) return;
    void ask(draft); setDraft('');
  }
  return <section className="ask" aria-labelledby="ask-title">
    <h4 id="ask-title">Ask about this issue</h4>
    {conversation.length > 0 && <ol className="ask-turns">
      {conversation.map(turn => <li key={turn.id} data-role={turn.role}>
        <span className="sr-only">{turn.role === 'user' ? 'You asked: ' : 'Answer: '}</span>
        <p>{turn.content}</p>
        {turn.shown.length > 0 && <div className="ask-parts">{turn.shown.map(part =>
          <Button key={part.part_id} size="sm" variant="ghost" onClick={() => onShow(part)}>Show {part.name}</Button>)}</div>}
      </li>)}
    </ol>}
    <p className="ask-status" role="status">{busy ? `Asking ${aiName ?? 'AI'}…` : ''}</p>
    {error && <p className="ask-error" role="alert">{error}</p>}
    <form className="ask-form" onSubmit={submit}>
      <label htmlFor={`ask-${findingId}`} className="sr-only">Your question</label>
      <Input id={`ask-${findingId}`} value={draft} maxLength={1000} autoComplete="off" placeholder="Why might this happen?"
        onChange={event => setDraft(event.target.value)} disabled={busy} />
      {busy ? <Button type="button" variant="outline" onClick={stop}><Square data-icon="inline-start" />Stop</Button>
        : <Button type="submit" variant="outline" disabled={!draft.trim()}><ArrowUp data-icon="inline-start" />Ask</Button>}
    </form>
  </section>;
}
