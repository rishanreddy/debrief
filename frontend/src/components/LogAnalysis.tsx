import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { Check, Info, LoaderCircle, RotateCcw, TriangleAlert } from 'lucide-react';
import { analysisApi } from '../services/analysis';
import { useAIDefault, useAISetup } from '../hooks/useAI';
import { useReviewStream } from '../hooks/useReviewStream';
import type { IntakeControls } from '../hooks/useIntake';
import { ReportRobot } from './ReportRobot';
import { MoreOptions, OptionSection, useMoreState } from './MoreOptions';
import { ErrorNotice } from './ErrorNotice';
import { AIConnectPrompt } from './ReviewSetup';
import { Button } from './ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from './ui/field';
import { Textarea } from './ui/textarea';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from './ui/alert-dialog';

const DESCRIPTION_KEY = 'robodiag.robot-description';
function readDescription(): string {
  try {
    const saved = localStorage.getItem(DESCRIPTION_KEY);
    if (saved !== null) return saved.slice(0, 2000);
    // Earlier versions kept the description beside the model choice.
    const earlier = z.object({ description: z.string() }).safeParse(JSON.parse(localStorage.getItem('robodiag.ai-choice') ?? 'null'));
    return earlier.success ? earlier.data.description.slice(0, 2000) : '';
  } catch { return ''; }
}

/** A short stable key: reopening a log can never start a second paid review of the same thing. */
function autoKey(parts: string[]): string {
  let first = 0x811c9dc5, second = 0x9e3779b9;
  for (const character of parts.join('|')) {
    first = Math.imul(first ^ character.charCodeAt(0), 0x01000193);
    second = Math.imul(second + character.charCodeAt(0), 0x85ebca6b) ^ (second >>> 13);
  }
  return `auto-${(first >>> 0).toString(16).padStart(8, '0')}${(second >>> 0).toString(16).padStart(8, '0')}`;
}

/** `children` are the log's own options (recorded data, file), which join the report's under "More options". */
export function LogAnalysis({ sessionId, intake, sampleData = false, children }: { sessionId: string; intake: IntakeControls; sampleData?: boolean; children?: ReactNode }) {
  const client = useQueryClient();
  const more = useMoreState();
  const [parameters, setParameters] = useSearchParams();
  const setup = useAISetup();
  const [description, setDescription] = useState(readDescription);
  const uploadingCAD = useIsMutating({ mutationKey: ['upload-cad'] }) > 0;
  const assetId = intake.asset?.id ?? null;
  const identity = useQuery({ queryKey: ['robot-model', assetId], queryFn: ({ signal }) => analysisApi.model(signal, assetId) });
  // While the review streams live, the page does not need to ask for progress.
  const streaming = useRef(false);
  const jobs = useQuery({ queryKey: ['analysis-jobs', sessionId], queryFn: ({ signal }) => analysisApi.jobs(sessionId, signal),
    refetchInterval: query => query.state.data?.some(item => item.status === 'queued' || item.status === 'processing') && !streaming.current ? 800 : false });
  const pending = jobs.data?.find(item => item.status === 'queued' || item.status === 'processing');
  const live = useReviewStream(pending?.id ?? null, sessionId);
  streaming.current = Boolean(live?.streaming);
  const reports = useQuery({ queryKey: ['analysis-reports', sessionId], queryFn: ({ signal }) => analysisApi.reports(sessionId, signal), refetchInterval: pending && !live?.streaming ? 800 : false });
  const revisions = useQuery({ queryKey: ['robot-revisions', sessionId], queryFn: ({ signal }) => analysisApi.revisions(sessionId, signal) });
  const ai = useAIDefault();
  const ready = ai.data?.state === 'ready' ? ai.data : null;
  const connection = ready?.connection ?? null;
  const modelId = ready?.model_id ?? null;
  useEffect(() => {
    try { localStorage.setItem(DESCRIPTION_KEY, description); } catch { /* Reviews also work without browser storage. */ }
  }, [description]);
  function started() {
    setParameters(previous => { const next = new URLSearchParams(previous); next.delete('report'); next.delete('finding'); return next; }, { replace: true });
    void client.invalidateQueries({ queryKey: ['analysis-jobs', sessionId] });
    void client.invalidateQueries({ queryKey: ['analysis-reports', sessionId] });
  }
  const revisionId = revisions.data?.find(item => item.model_fingerprint === identity.data?.fingerprint)?.id ?? null;
  const run = useMutation({ mutationFn: (key: string) => {
    if (!connection || !modelId) throw new Error('Connect AI first.');
    return analysisApi.run(sessionId, { revision_id: revisionId, model_asset_id: assetId, connection_id: connection.id, model_id: modelId,
      allow_external: connection.usage_source !== 'local', robot_description: description, max_calls: 4, time_budget_seconds: connection.usage_source === 'local' ? 120 : 90 }, key);
  }, onSuccess: started });
  const basic = useMutation({ mutationFn: (revision?: string) => analysisApi.run(sessionId, { revision_id: revision ?? revisionId, model_asset_id: assetId, allow_external: false }, crypto.randomUUID()), onSuccess: started });
  // Parts this team already confirmed for this robot model apply to a new log without being confirmed again.
  const fingerprint = identity.data?.fingerprint ?? null;
  const [carried, setCarried] = useState<string | null>(null);
  const carrying = Boolean(fingerprint && revisions.data && !revisionId && carried !== fingerprint);
  const carry = useMutation({ mutationFn: (value: { model_fingerprint: string; model_asset_id: string | null }) => analysisApi.carryOver(sessionId, value),
    onSuccess: async revision => {
      // None means there was nothing to carry, or that the first check carried them while this page loaded.
      await client.invalidateQueries({ queryKey: ['robot-revisions', sessionId] });
      // Without AI nothing else applies them, so the basic checks run again with them.
      if (revision && !ready) basic.mutate(revision.id);
    },
    onSettled: (_revision, _error, value) => setCarried(value.model_fingerprint) });
  const { mutate: carryOver, isPending: carryingOver } = carry;
  useEffect(() => {
    if (carrying && !carryingOver && fingerprint) carryOver({ model_fingerprint: fingerprint, model_asset_id: assetId });
  }, [carrying, carryingOver, fingerprint, assetId, carryOver]);
  const cancel = useMutation({ mutationFn: (id: string) => analysisApi.cancel(id), onSuccess: () => { void client.invalidateQueries({ queryKey: ['analysis-jobs', sessionId] }); } });
  const [confirmAgain, setConfirmAgain] = useState(false);
  const report = reports.data?.find(item => item.id === parameters.get('report')) ?? reports.data?.[0];
  const completedReportId = jobs.data?.find(item => item.report_id)?.report_id;
  useEffect(() => {
    if (!completedReportId) return;
    void client.invalidateQueries({ queryKey: ['analysis-reports', sessionId] });
    // A finished report opens the later steps in the sidebar.
    void client.invalidateQueries({ queryKey: ['headset-reports'] });
  }, [client, completedReportId, sessionId]);

  // Review automatically once the robot model, saved results, and AI choice are settled.
  const reviewed = reports.data?.some(item => item.provenance.model_id !== null && (item.model_asset_id ?? null) === assetId) ?? false;
  const settled = Boolean(jobs.data && reports.data && revisions.data && identity.data && !intake.model.isPending && !uploadingCAD && !pending && !carrying && !carryingOver);
  const key = connection && modelId ? autoKey([sessionId, connection.id, modelId, assetId ?? 'installed', description]) : null;
  const attempted = useRef(new Set<string>());
  const { mutate: startReview, isPending: starting } = run;
  useEffect(() => {
    if (!key || !settled || reviewed || starting || attempted.current.has(key)) return;
    attempted.current.add(key);
    startReview(key, { onError: error => { if (/already being checked/i.test(error.message)) attempted.current.delete(key); } });
  }, [key, settled, reviewed, starting, startReview]);

  // A log checked before the team added or updated its robot, or by a version that needed AI to find a
  // place, is checked once more by itself so its findings appear on the CAD. A report someone has already
  // marked up stays as they left it.
  const unplaced = Boolean(report && (report.findings.length || !report.coverage.read_in_full) && identity.data?.kind === 'cad' && reports.data?.every(item => item.model_context?.fingerprint !== fingerprint && !item.provenance.model_id));
  const marked = useQuery({ queryKey: ['reviews', report?.id], enabled: unplaced, queryFn: ({ signal }) => { if (!report) throw new Error('No report.'); return analysisApi.reviews(report.id, signal); } });
  const placeKey = unplaced && marked.data?.length === 0 && ai.data && !ready && settled && !basic.isPending && fingerprint ? autoKey(['place', sessionId, fingerprint, revisionId ?? '']) : null;
  // It can only add a place. If it cannot run, the report on the page is still right, so nothing is reported.
  const { mutate: place } = useMutation({ mutationFn: (key: string) => analysisApi.run(sessionId, { revision_id: revisionId, model_asset_id: assetId, allow_external: false }, key), onSuccess: started });
  useEffect(() => {
    if (!placeKey || attempted.current.has(placeKey)) return;
    attempted.current.add(placeKey);
    place(placeKey);
  }, [placeKey, place]);

  const latestJob = jobs.data?.[0];
  // AI was asked but nothing it was sent could be reviewed. Having nothing worth sending is different.
  const aiUnavailable = Boolean(report?.provenance.model_id && report.coverage.ai_total_chunks > 0 && report.coverage.ai_completed_chunks === 0);
  const partial = Boolean(report?.provenance.model_id && report.coverage.ai_completed_chunks > 0 && report.coverage.ai_completed_chunks < report.coverage.ai_total_chunks);
  const rejected = report?.coverage.ai_rejected_proposals ?? 0;
  // Older saved reports have the validation limitation, but no rejection counter.
  const withheld = rejected > 0 || Boolean(report?.coverage.limitations.includes('AI proposals with unverifiable evidence or measurements were rejected.'));
  // A newer job that ended without a report is what the person needs to hear about, even when an older report is shown.
  const failedLatest = Boolean(latestJob?.status === 'failed' && latestJob.id !== report?.job_id);
  const cancelled = Boolean(latestJob?.status === 'cancelled' && report && latestJob.id === report.job_id && report.provenance.model_id);
  const waitingToStart = Boolean(key && !reviewed && !pending && (!settled || starting || (run.isSuccess && jobs.isFetching)));
  const needsAI = Boolean(ai.data && ai.data.state !== 'ready' && !reviewed);
  let title: string, detail: string, busy = false;
  const progress = live?.state;
  const done = progress?.completed ?? pending?.completed_chunks ?? 0, total = progress?.total ?? pending?.total_chunks ?? 0;
  if (pending) {
    busy = true;
    const stage = progress?.stage ?? pending.stage;
    title = stage.startsWith('AI') ? 'AI is reviewing your log' : 'Checking your log';
    detail = `${stage}.${total ? ` ${done} of ${total} parts reviewed.` : ''} You can keep exploring.`;
  } else if (waitingToStart || ai.isPending) {
    busy = true; title = 'Getting ready to review'; detail = ai.isPending ? 'Checking your AI connection.' : 'Waiting for your robot model and saved results.';
  } else if (failedLatest && latestJob) {
    title = 'The review stopped'; detail = latestJob.message ?? 'Analysis could not finish. Your saved results are still available. Try again or change the AI.';
  } else if (cancelled) {
    title = 'AI review cancelled'; detail = 'Basic checks and anything AI had finished are saved. Continue the review whenever you like.';
  } else if (aiUnavailable) {
    title = 'AI could not review this log'; detail = 'Basic checks are still available below. Try again, or change the AI.';
  } else if (partial && report) {
    title = 'AI reviewed part of this log';
    detail = `Reviewed ${report.coverage.ai_completed_chunks} of ${report.coverage.ai_total_chunks} parts within its limit. Review again to continue where it stopped.`;
  } else if (withheld) {
    title = 'Some AI suggestions could not be verified';
    detail = `${rejected ? `${rejected} ${rejected === 1 ? 'suggestion was' : 'suggestions were'}` : 'Some suggestions were'} withheld because the evidence or part location could not be verified. Basic checks and validated findings are still available below.`;
  } else if (report?.provenance.model_id) {
    const { notable_total: total, notable_reviewed: reviewed, ai_total_chunks: planned } = report.coverage;
    title = 'AI review finished';
    detail = planned === 0 && report.coverage.total_records > 0 ? `Reviewed with ${report.provenance.model_id}. It found no messages, status changes, or unusual readings in this log. Basic checks read every reading.`
      : total > 0 ? `Reviewed with ${report.provenance.model_id}. AI looked at ${reviewed < total ? `the ${reviewed.toLocaleString()} most notable of ${total.toLocaleString()}` : `all ${total.toLocaleString()}`} events in this log: messages, status changes, and unusual readings. Basic checks read every reading.`
      : `Reviewed with ${report.provenance.model_id}. Findings and where to look are below.`;
  } else if (sampleData) {
    title = 'Sample results'; detail = 'Practice data only. Open a real log whenever you are ready.';
  } else if (needsAI) {
    title = 'Basic checks finished'; detail = 'Connect AI to find more issues and explain them in more detail.';
  } else {
    title = 'Checks finished'; detail = 'Your saved results are below.';
  }
  const canRun = Boolean(connection && modelId && settled && !starting);
  // Trying again uses AI when it is ready. Without AI it repeats the basic checks.
  const retry = () => { if (connection && modelId) run.mutate(crypto.randomUUID()); else basic.mutate(); };
  const canRetry = connection && modelId ? canRun : Boolean(settled && !basic.isPending);
  const finishedAI = Boolean(report?.provenance.model_id && !busy && !failedLatest && !aiUnavailable && !partial && !cancelled && !withheld);
  const attention = aiUnavailable || failedLatest || withheld || partial || cancelled;
  const state = busy ? 'busy' : attention ? 'attention' : needsAI && !sampleData ? 'action' : 'quiet';
  const options = <OptionSection title="Previous reports and analysis options">
      {reports.data && reports.data.length > 1 && <Field><FieldLabel htmlFor="report-history">Saved report</FieldLabel><select id="report-history" className="form-select" value={report?.id ?? ''} onChange={event => {
        const id = event.target.value; setParameters(previous => { const next = new URLSearchParams(previous); next.set('report', id); next.delete('finding'); return next; }, { replace: true });
      }}>{reports.data.map(item => <option value={item.id} key={item.id}>{new Date(item.created_at).toLocaleString()} · {item.provenance.model_id ?? 'Basic checks'}</option>)}</select></Field>}
      <FieldGroup><Field><FieldLabel htmlFor="robot-description">Anything AI should know about your robot?</FieldLabel>
        <Textarea id="robot-description" rows={2} maxLength={2000} value={description} onChange={event => setDescription(event.target.value)} placeholder="For example: the intake controller is CAN 12, and the intake is the front roller assembly." />
        <FieldDescription>Optional. Subsystem names or device IDs your team knows help AI place problems. It is used the next time AI reviews a log. Do not include passwords or API keys.</FieldDescription></Field></FieldGroup>
      <div className="log-actions">
        {connection && modelId && <Button variant="outline" disabled={!canRun} onClick={() => run.mutate(crypto.randomUUID())}>Review again with AI</Button>}
        <Button variant="outline" disabled={basic.isPending || Boolean(pending) || !revisions.data || !jobs.data} onClick={() => basic.mutate()}>Run basic checks only</Button>
        {connection && <Button variant="ghost" onClick={setup.open}>Change AI</Button>}
      </div>
      <p className="log-hint">Basic checks run automatically when a log opens. AI uses up to four requests per review, within ninety seconds (two minutes for a model on this computer). A report says how much of a large log AI looked at, and reviewing again reuses completed sections.</p>
  </OptionSection>;
  return <section className="log-analysis" aria-label="Log checks">
    <section className="review-status" aria-label="AI review" aria-busy={busy} data-state={state}>
      <div className="review-status-main">
        <span className="review-status-icon" aria-hidden="true" data-state={busy ? 'busy' : aiUnavailable || failedLatest || withheld || partial || cancelled ? 'warning' : finishedAI ? 'done' : 'info'}>{busy ? <LoaderCircle className="animate-spin" /> : aiUnavailable || failedLatest || withheld || partial || cancelled ? <TriangleAlert /> : finishedAI ? <Check /> : <Info />}</span>
        <div><h2 aria-live="polite" aria-atomic="true">{title}</h2>{(!needsAI || sampleData) && !finishedAI && <p role="status">{detail}</p>}
        </div>
        <div className="analysis-actions">
          {pending && <Button variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate(pending.id)}>Cancel review</Button>}
          {!pending && !failedLatest && !withheld && (partial || cancelled) && <Button variant="outline" disabled={!canRun} onClick={() => run.mutate(crypto.randomUUID())}>Continue review</Button>}
          {!pending && (aiUnavailable || failedLatest || withheld) && <>
            <Button disabled={!canRetry} onClick={retry}>Try again</Button>
            <Button variant="ghost" onClick={setup.open}>Change AI</Button></>}
          {!pending && report && !waitingToStart && <Button variant="ghost" size="sm" disabled={!canRetry} onClick={() => setConfirmAgain(true)}>
            <RotateCcw data-icon="inline-start" />Review again</Button>}
        </div>
      </div>
      {busy && <span className="review-progress" aria-hidden="true" data-known={total ? true : undefined}
        style={total ? { ['--progress' as string]: `${Math.max(6, Math.round(done / total * 100))}%` } : undefined} />}
      {busy && report && progress && progress.found.length > 0 && <details className="review-live">
        <summary>{progress.found.length} found so far</summary>
        <ul aria-label="Found so far">{progress.found.map(item => <li key={item.id}><span>{item.title}</span>{item.places.length > 0 && <small>Where to look: {item.places.join(', ')}</small>}</li>)}</ul>
      </details>}
      {finishedAI && <details className="review-completion"><summary>Review details</summary><p>{detail}</p></details>}
      {needsAI && ai.data && !sampleData && <AIConnectPrompt ai={ai.data} onRetry={() => { void ai.refetch(); }} />}
      {ai.error && <ErrorNotice error={ai.error} title="AI settings could not be loaded" onRetry={() => { void ai.refetch(); }} />}
      {report?.model_asset_id && assetId && report.model_asset_id !== assetId && !pending && <p role="status" className="log-hint">New CAD is ready. Saved results still show their original robot.{canRun ? ' Review again to place findings on the new model.' : ''}</p>}
      {[run.error, basic.error, cancel.error].map((error, index) => error && !/already being checked/i.test(error.message) && <ErrorNotice key={index} error={error} />)}
      <AlertDialog open={confirmAgain} onOpenChange={setConfirmAgain}>
        <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Review this log again?</AlertDialogTitle>
          <AlertDialogDescription>{connection && modelId ? 'Run another AI review with the current settings.' : 'Run the basic checks again.'} Earlier reports and their notes stay available under Saved report.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction disabled={!canRetry} onClick={retry}>Start new review</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
    {jobs.error && <ErrorNotice error={jobs.error} title="Analysis progress could not be loaded" onRetry={() => { void jobs.refetch(); }} />}
    {identity.error && <ErrorNotice error={identity.error} title="The robot model could not be checked" onRetry={() => { void identity.refetch(); }} />}
    {reports.error && <ErrorNotice error={reports.error} title="Saved results could not be loaded" onRetry={() => { void reports.refetch(); }} />}
    {revisions.error && <ErrorNotice error={revisions.error} title="Part assignments could not be loaded" onRetry={() => { void revisions.refetch(); }} />}
    {reports.isPending && <p className="log-hint" role="status">Opening the saved results...</p>}
    {!report && busy && <div className="pending-workbench">
      <div className="pending-stage" aria-hidden="true"><LoaderCircle className="animate-spin" /><p>Your robot appears here, with each issue on its part.</p></div>
      <section className="pending-findings" aria-labelledby="pending-findings-title">
        <h2 id="pending-findings-title">Found so far</h2>
        {progress?.found.length ? <ol aria-label="Found so far">{progress.found.map((item, index) => <li key={item.id}>
          <span className="balloon" aria-hidden="true">{index + 1}</span>
          <span>{item.title}{item.places.length > 0 && <small>Where to look: {item.places.join(', ')}</small>}</span>
        </li>)}</ol>
          : <><p className="log-hint">Issues appear here as the review finds them.</p><ol className="pending-skeleton" aria-hidden="true"><li /><li /><li /></ol></>}
      </section>
    </div>}
    {report ? <ReportRobot key={`${report.id}:${report.model_asset_id ?? assetId ?? 'installed'}`} report={report} modelAssetId={assetId} intake={intake} more={more}>{options}{children}</ReportRobot> : <MoreOptions state={more}>{options}{children}</MoreOptions>}
  </section>;
}
