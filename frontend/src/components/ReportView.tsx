import { useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import type { AnalysisReport, RealFinding, SuggestedPart } from '../types/analysis';
import { Balloon, FindingsList, clock } from './FindingsList';
import { logTime } from '../types/logs';
import { analysisApi } from '../services/analysis';
import { useReportDrafts } from '../hooks/useReportDrafts';
import { ErrorNotice, SourceDialog } from './LogWorkspace';
import { Button } from './ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from './ui/field';
import { Textarea } from './ui/textarea';
import { Alert, AlertDescription, AlertTitle } from './ui/alert';
import { Badge } from './ui/badge';
import { ChevronLeft, ChevronRight, Crosshair, Info, MapPinCheck, MapPinOff, OctagonAlert, TriangleAlert } from 'lucide-react';

const SEVERITY = {
  critical: { label: 'Critical', variant: 'destructive', Icon: OctagonAlert },
  warning: { label: 'Warning', variant: 'warning', Icon: TriangleAlert },
  info: { label: 'Review', variant: 'secondary', Icon: Info },
} as const;

/** A Driver Station event log never holds every reading, so its checks are always "incomplete". When all of
 * it was read and nothing was wrong, that is a clean result for this kind of file, not a failed check. */
function isClean(report: AnalysisReport): boolean {
  const { read_in_full: whole, ai_completed_chunks: done, ai_total_chunks: planned, ai_rejected_proposals: rejected } = report.coverage;
  return whole && report.provenance.parser_version.startsWith('driver-station') && done === planned && !rejected;
}

/** How much of the log was read, what limits the review, and the downloads. */
export function CoverageDetails({ report }: { report: AnalysisReport }) {
  return <>
    <p>{report.coverage.checked_records.toLocaleString()} of {report.coverage.total_records.toLocaleString()} readings checked.{report.provenance.model_id && ` ${report.coverage.ai_reviewed_records.toLocaleString()} readings included in AI review.`}</p>
    {report.provenance.model_id && <p>Model: {report.provenance.model_id}. {report.provenance.calls_made} AI requests attempted through {report.provenance.provider}.</p>}
    {report.provenance.source_report_id && <p>Location confirmed using an existing analysis. No new AI request was needed.</p>}
    <ul>{report.coverage.limitations.map(value => <li key={value}>{value}</li>)}</ul>
    <div className="log-actions"><Button asChild variant="outline"><a href={`/api/v1/reports/${report.id}/export`}>Download report</a></Button><Button asChild variant="ghost"><a href={`/api/v1/reports/${report.id}/export?format=json`}>Download evidence manifest</a></Button></div>
  </>;
}

export function ReportView({ ask, report, onSelect, selectedId, showCoverage = true, onAssign, timeFiltered = false, onPreviewPart, onShowLocation, onConfirmPart, confirming = false, aside = [], onSetAside, onRestore }: {
  report: AnalysisReport; onSelect?: (id: string) => void; selectedId?: string | null;
  showCoverage?: boolean; onAssign?: (signalId: number) => void; timeFiltered?: boolean;
  onPreviewPart?: (part: SuggestedPart) => void; onShowLocation?: (componentId: string) => void; onConfirmPart?: (findingId: string, part: SuggestedPart) => void; confirming?: boolean;
  /** A way to ask about the selected finding, placed after its checks. */
  ask?: (findingId: string) => ReactNode;
  /** Findings the team marked as not a problem, listed quietly with a way back. */
  aside?: RealFinding[]; onSetAside?: (findingId: string) => void; onRestore?: (findingId: string) => void;
}) {
  const [parameters, setParameters] = useSearchParams();
  const client = useQueryClient();
  const [record, setRecord] = useState<number | null>(null);
  const { drafts, setDrafts, stored } = useReportDrafts(report);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const reviews = useQuery({ queryKey: ['reviews', report.id], queryFn: ({ signal }) => analysisApi.reviews(report.id, signal) });
  const review = useMutation({ mutationFn: (value: { findingId: string; status: 'confirmed' | 'dismissed' | 'unresolved'; note: string }) =>
    analysisApi.review(report.id, value.findingId, { status: value.status, note: value.note }),
  onSuccess: (_result, value) => {
    setDrafts(previous => previous[value.findingId] === value.note ? { ...previous, [value.findingId]: '' } : previous);
    void client.invalidateQueries({ queryKey: ['reviews', report.id] });
  } });
  const active = report.findings.find(item => item.id === (selectedId ?? parameters.get('finding'))) ?? report.findings[0];
  const clean = isClean(report);
  const activeIndex = report.findings.findIndex(item => item.id === active?.id);
  const severity = active ? SEVERITY[active.severity] : null;
  const SeverityIcon = severity?.Icon;
  const suggested = active?.suggested_parts[0];
  // Several places often share one reason, such as the battery, breaker, and hub for a brownout.
  const sharedReason = active && active.suggested_parts.length > 1
    && active.suggested_parts.every(part => part.explanation === suggested?.explanation) ? suggested?.explanation : null;
  const note = active ? drafts[active.id] ?? '' : '';
  const latestReview = reviews.data?.filter(item => item.finding_id === active?.id).at(-1);
  const previousReviews = reviews.data?.filter(item => item.finding_id === active?.id).slice(0, -1) ?? [];
  function select(id: string) {
    if (!onSelect) setParameters(previous => { const next = new URLSearchParams(previous); next.set('report', report.id); next.set('finding', id); return next; }, { replace: true });
    review.reset();
    onSelect?.(id);
  }
  function saveReview(status: 'confirmed' | 'dismissed' | 'unresolved') {
    if (active) review.mutate({ findingId: active.id, status, note });
  }
  return <section className="report-view" aria-label="Saved diagnostic report">
    <div className="log-section-heading"><h2>{report.findings.length ? `${report.findings.length} possible ${report.findings.length === 1 ? 'issue' : 'issues'}` : timeFiltered ? 'No findings at this time' : report.assessment !== 'incomplete' ? 'No issues found in the checked data' : clean ? 'No problems found in this log' : 'More information is needed'}</h2>
      {report.sample_data && <div className="log-actions"><Badge variant="secondary">Practice data</Badge></div>}</div>
    {report.assessment === 'incomplete' && <p className="log-hint" role="status">{clean ? 'Everything in this log was read. A problem that wrote nothing to it would not show here.' : 'Some checks are incomplete. Missing data may hide other issues.'}</p>}
    <div className="report-body">{(report.findings.length > 0 || aside.length > 0) && <FindingsList findings={report.findings} selectedId={active?.id} onSelect={select} aside={aside} onRestore={onRestore} />}
    {active && <article className="real-finding-detail" aria-label="Selected finding">
      <div className="finding-head"><Balloon number={activeIndex + 1} severity={active.severity} selected />
        <div><h3 aria-live="polite" aria-atomic="true">{active.title}</h3>
          <p className="review-meta"><span className="severity-word" data-severity={active.severity}>{SeverityIcon && <SeverityIcon aria-hidden="true" />}{severity?.label}</span><span>{active.origin === 'llm' ? 'AI suggestion' : 'Basic check'}</span><span title={logTime(active.start_us)}>{clock(active.start_us)}</span></p></div>
        {report.findings.length > 1 && <div className="finding-nav"><Button variant="ghost" size="icon" aria-label="Previous issue" disabled={activeIndex <= 0} onClick={() => { const previous = report.findings[activeIndex - 1]; if (previous) select(previous.id); }}><ChevronLeft /></Button>
          <Button variant="ghost" size="icon" aria-label="Next issue" disabled={activeIndex >= report.findings.length - 1} onClick={() => { const next = report.findings[activeIndex + 1]; if (next) select(next.id); }}><ChevronRight /></Button></div>}</div>
      {active.hypotheses[0] && <div className="finding-cause"><h4>Possible cause</h4><p>{active.hypotheses[0]}</p></div>}
      {active.components.length > 0 ? <section className="location-sign" aria-label="Confirmed location"><span className="sign-icon" aria-hidden="true"><MapPinCheck /></span>
        <p className="confirmed-location">Confirmed location: {active.components.map(component => component.name).join(', ')}</p>
        {onShowLocation && <div className="log-actions location-actions">{active.components.map(component => <Button key={component.id} variant="outline" size="sm" onClick={() => onShowLocation(component.id)}>{active.components.length === 1 ? 'Show on robot' : `Show ${component.name}`}</Button>)}</div>}
      </section> : suggested ? <section className="suggested-locations" aria-label="Where to look"><span className="sign-icon" aria-hidden="true"><Crosshair /></span>
        <div className="where-body"><h4>Where to look</h4>
          <ul className="where-to-look">{active.suggested_parts.map((part, index) => <li key={part.id}>
            <div className="where-place"><p id={`place-${part.id}`} className="where-name">{part.name}</p>
              {!sharedReason && <p className="log-hint">{part.explanation}</p>}</div>
            {onPreviewPart && <Button variant={index === 0 ? 'default' : 'outline'} size="sm" aria-describedby={`place-${part.id}`} onClick={() => onPreviewPart(part)}>Show on robot</Button>}
          </li>)}</ul>
          {sharedReason && <p className="log-hint">{sharedReason}</p>}
          <p className="where-caveat">{active.suggested_parts.every(part => part.confidence === 'uncertain') ? 'A place to start, not a confirmed cause.' : 'Suggested by AI.'} Check the physical robot to verify.</p>
        </div>
      </section> : <p className="no-location"><MapPinOff aria-hidden="true" /><span>{active.location_note ?? (active.origin === 'llm' ? 'AI could not identify a part from this evidence.' : 'This basic check has no part location yet.')}</span></p>}
      <div><h4>What to check</h4><ol>{active.recommended_checks.map(value => <li key={value}>{value}</li>)}</ol></div>
      <div className="recorded-observation"><h4>What the log recorded</h4><p>{active.observation}</p></div>
      {onSetAside && <div className="finding-actions"><Button variant="outline" size="sm" onClick={() => onSetAside(active.id)}>Not a problem</Button></div>}
      {ask?.(active.id)}
      <details className="finding-more"><summary>More about this issue</summary><div className="finding-more-body">
        {active.hypotheses.length > 1 && <section><h4>More possible explanations</h4><ul>{active.hypotheses.slice(1).map(value => <li key={value}>{value}</li>)}</ul></section>}
        <section><h4>Recorded evidence</h4><div className="report-evidence">{active.evidence.map(evidence => <div key={evidence.ordinal}>
          <p>{evidence.signal_name} at {logTime(evidence.timestamp_us)}</p><pre>{evidence.value}</pre>
          <Button variant="outline" size="sm" onClick={event => { trigger.current = event.currentTarget; setRecord(evidence.ordinal); }}>View source</Button>
        </div>)}</div></section>
        {active.limitations.length > 0 && <section><h4>Uncertainty and missing information</h4><ul>{active.limitations.map(value => <li key={value}>{value}</li>)}</ul></section>}
        {(suggested || onAssign) && <section className="location-details"><h4>Location details</h4>
          {active.suggested_parts.map((part, index) => <div className="location-candidate" key={part.id}><p><strong>{part.name}</strong>{index > 0 ? ' · Another possible location' : ''}</p><p className="log-hint">{part.explanation}</p><p className="log-hint">For {active.evidence.find(item => item.signal_id === part.signal_id)?.signal_name ?? 'the recorded signal'}. Based on part names, not verified wiring.</p>
            <div className="log-actions">{index > 0 && onPreviewPart && <Button variant="outline" size="sm" onClick={() => onPreviewPart(part)}>Show on robot</Button>}{onConfirmPart && <Button variant="outline" size="sm" disabled={confirming} onClick={() => onConfirmPart(active.id, part)}>Mark as correct</Button>}</div></div>)}
          {onAssign && <><p className="log-hint">Optional: if you know which part this reading belongs to, you can save its location.</p><Button variant="outline" onClick={() => { const evidence = active.evidence[0]; if (evidence) onAssign(evidence.signal_id); }}>Assign to a part</Button></>}
        </section>}
        <section><h4>Record what you found{latestReview ? ` · ${latestReview.status}` : ''}</h4>
          <FieldGroup className="review-form"><Field><FieldLabel htmlFor={`review-${report.id}`}>Repair or inspection note</FieldLabel><Textarea id={`review-${report.id}`} value={note} maxLength={2000} rows={3} aria-describedby={`review-help-${report.id}`} onChange={event => { const text = event.target.value; setDrafts(previous => ({ ...previous, [active.id]: text })); }} />
            <FieldDescription id={`review-help-${report.id}`}>{stored ? 'Drafts stay in this browser tab until you save a status below. ' : 'Drafts cannot be kept in this browser. Save a status before leaving the report. '}Previous reviews stay saved.</FieldDescription></Field>
            <div className="log-actions"><Button variant="outline" disabled={review.isPending} onClick={() => saveReview('confirmed')}>Confirm issue</Button><Button variant="ghost" disabled={review.isPending} onClick={() => saveReview('unresolved')}>Keep unresolved</Button></div>
            {review.isPending && <p className="log-hint" role="status">Saving your review...</p>}
            {latestReview && <p className="log-hint" role="status">Latest review: {latestReview.status}. {latestReview.note}</p>}
            {previousReviews.length > 0 && <details><summary>Previous reviews ({previousReviews.length})</summary><ul>{previousReviews.map(item => <li key={item.id}><time dateTime={item.created_at}>{new Date(item.created_at).toLocaleString()}</time>: {item.status}. {item.note}</li>)}</ul></details>}
            {reviews.error && <ErrorNotice error={reviews.error} title="Saved reviews could not be loaded" onRetry={() => { void reviews.refetch(); }} />}
          </FieldGroup>
        </section>
      </div></details>
      {review.error && <ErrorNotice error={review.error} />}
    </article>}</div>
    {!active && <Alert><AlertTitle>{timeFiltered ? 'Try another time in the log' : report.assessment === 'incomplete' && !clean ? 'Continue with the recorded data' : 'Keep checking the robot'}</AlertTitle><AlertDescription>{timeFiltered ? 'Move the time control or choose Show all times to return to the complete finding list.' : 'Explore the recorded data under More options, or add an optional AI review. A log can only describe what was recorded.'}</AlertDescription></Alert>}
    {showCoverage && <details className="log-file-details"><summary>Review coverage and report details</summary><CoverageDetails report={report} /></details>}
    {record !== null && <SourceDialog sessionId={report.session_id} ordinal={record} returnFocus={() => trigger.current?.focus()} onClose={() => setRecord(null)} />}
  </section>;
}
