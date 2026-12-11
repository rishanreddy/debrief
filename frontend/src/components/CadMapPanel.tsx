import { useId } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle } from 'lucide-react';
import { modelAssets } from '../services/modelAssets';
import { useAIDefault } from '../hooks/useAI';
import { PART_KINDS, type CadMap } from '../types/analysis';
import { Button } from './ui/button';
import { NativeSelect, NativeSelectOption } from './ui/native-select';
import { ErrorNotice } from './ErrorNotice';

type Question = CadMap['questions'][number];
const SOURCE = { team: 'You', ai: 'AI', name: 'From its name' } as const;
// Not an answer: an empty value means "not in this model" or "not sure".
const CHOOSE = '__choose';

function answerLabel(question: Question, value: string | null) {
  return question.options.find(option => option.value === value)?.label ?? value ?? '';
}

/**
 * How Debrief reads the team's robot model: the questions it still has, what is already
 * answered, and every part with its kind. Answers decide where a log's issues are shown.
 */
export function CadMapPanel({ assetId }: { assetId: string }) {
  const client = useQueryClient();
  const ai = useAIDefault();
  const map = useQuery({ queryKey: ['cad-map', assetId], queryFn: ({ signal }) => modelAssets.map(assetId, signal),
    refetchInterval: query => query.state.data?.audit === 'running' ? 1500 : false });
  const save = (next: CadMap) => client.setQueryData(['cad-map', assetId], next);
  const answer = useMutation({ mutationFn: (value: { question_id: string; value: string }) => modelAssets.answer(assetId, value), onSuccess: save });
  const fix = useMutation({ mutationFn: (value: { part_id: string; kind: (typeof PART_KINDS)[number] }) => modelAssets.fixKind(assetId, value), onSuccess: save });
  const check = useMutation({ mutationFn: () => modelAssets.check(assetId), onSuccess: save });
  if (map.isPending) return <p className="log-hint" role="status">Reading your robot model…</p>;
  if (map.error) return <ErrorNotice error={map.error} title="The robot model could not be read" onRetry={() => { void map.refetch(); }} />;
  const data = map.data;
  const open = data.questions.filter(question => question.decided_by === null);
  const answered = data.questions.filter(question => question.decided_by !== null);
  const aiReady = ai.data?.state === 'ready';
  const status = data.audit === 'running' ? 'AI is checking your robot model.'
    : data.audit === 'failed' ? data.audit_message ?? 'The AI could not check this model.'
    : data.audit === 'waiting' && !aiReady ? 'Connect AI and it will check your robot model and answer what it can.'
    : open.length ? `${open.length} ${open.length === 1 ? 'question needs' : 'questions need'} you. Answers help Debrief show each issue on the right part.`
    : 'Nothing needs you. Debrief knows where each kind of issue belongs on this robot.';
  const busy = answer.isPending || fix.isPending;
  return <section className="cad-map" aria-labelledby="cad-map-title">
    <h3 id="cad-map-title">How Debrief reads your robot</h3>
    <p className="cad-map-status" role="status">{data.audit === 'running' && <LoaderCircle className="animate-spin" aria-hidden="true" />}{status}
      {data.audit === 'failed' && aiReady && <Button size="sm" variant="ghost" disabled={check.isPending} onClick={() => check.mutate()}>Check again</Button>}</p>
    {open.length > 0 && <ol className="cad-map-questions">{open.map(question =>
      <QuestionRow key={question.id} question={question} disabled={busy} onAnswer={value => answer.mutate({ question_id: question.id, value })} />)}</ol>}
    {answer.error && <ErrorNotice error={answer.error} />}
    {answered.length > 0 && <details className="cad-map-more"><summary>Answered ({answered.length})</summary>
      <ol className="cad-map-questions">{answered.map(question =>
        <QuestionRow key={question.id} question={question} disabled={busy} onAnswer={value => answer.mutate({ question_id: question.id, value })} />)}</ol></details>}
    <details className="cad-map-more"><summary>All parts ({data.parts.length})</summary>
      {fix.error && <ErrorNotice error={fix.error} />}
      <table className="cad-map-parts"><thead><tr><th scope="col">Part</th><th scope="col">Kind</th><th scope="col">Subsystem</th></tr></thead>
        <tbody>{data.parts.map(part => <tr key={part.id}>
          <th scope="row">{part.name}{part.role && <small>{part.role}</small>}</th>
          <td><NativeSelect aria-label={`Kind of ${part.name}`} value={part.kind} disabled={busy || Boolean(part.role)}
            onChange={event => fix.mutate({ part_id: part.id, kind: event.target.value as (typeof PART_KINDS)[number] })}>
            {PART_KINDS.map(kind => <NativeSelectOption key={kind} value={kind}>{kind}</NativeSelectOption>)}</NativeSelect></td>
          <td>{data.outline.find(entry => entry.id === part.subsystem)?.name ?? ''}{part.purpose && <small>{part.purpose}</small>}</td>
        </tr>)}</tbody></table>
    </details>
  </section>;
}

function QuestionRow({ question, disabled, onAnswer }: { question: Question; disabled: boolean; onAnswer: (value: string) => void }) {
  const id = useId();
  return <li>
    <label htmlFor={id}>{question.text}</label>
    <div className="cad-map-answer">
      <NativeSelect id={id} defaultValue={question.answer ?? CHOOSE} key={`${question.id}:${question.answer ?? ''}`} disabled={disabled}
        onChange={event => { if (event.target.value !== CHOOSE) onAnswer(event.target.value); }}>
        {question.answer === null && <NativeSelectOption value={CHOOSE} disabled>Choose</NativeSelectOption>}
        {question.options.map(option => <NativeSelectOption key={option.value || 'none'} value={option.value}>{option.label}</NativeSelectOption>)}
      </NativeSelect>
      {question.decided_by ? <small>{SOURCE[question.decided_by]}</small>
        : question.suggestion !== null && <Button size="sm" variant="outline" disabled={disabled} onClick={() => onAnswer(question.suggestion ?? '')}>
          Use AI’s guess: {answerLabel(question, question.suggestion)}</Button>}
    </div>
  </li>;
}
