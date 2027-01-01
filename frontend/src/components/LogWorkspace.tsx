import { useDeferredValue, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, CircleAlert, FileText, FlaskConical, History, Info, Lock, LoaderCircle, Trash2, TriangleAlert, Upload } from 'lucide-react';
import { logsApi } from '../services/logs';
import { logTime, logTitle, resultLabel, signalLabel, startedAt, type LogImport, type LogSignal, type ReadyImport } from '../types/logs';
import { Alert, AlertDescription, AlertTitle } from './ui/alert';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';
import { LogAnalysis } from './LogAnalysis';
import { OptionSection } from './MoreOptions';
import { Intake } from './Intake';
import { StationLogs, useStationLogs } from './StationLogs';
import { ErrorNotice } from './ErrorNotice';
import { SignalTrend } from './SignalTrend';
import { clearReportDrafts } from '../hooks/useReportDrafts';
import type { AnalysisReport } from '../types/analysis';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from './ui/alert-dialog';
import { useFileDrop } from '../hooks/useFileDrop';
import { useIntake, type IntakeControls } from '../hooks/useIntake';
import { useAIDefault } from '../hooks/useAI';
import { fromList, INTAKE_ACCEPT } from '../lib/intake';

export { ErrorNotice };

export function SourceDialog({ sessionId, ordinal, onClose, returnFocus }: {
  sessionId: string; ordinal: number; onClose: () => void; returnFocus: () => void;
}) {
  const evidence = useQuery({ queryKey: ['log-evidence', sessionId, ordinal], queryFn: ({ signal }) => logsApi.evidence(sessionId, ordinal, signal) });
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="log-source-dialog" onCloseAutoFocus={event => { event.preventDefault(); returnFocus(); }}>
      <DialogHeader><DialogTitle>Original log record</DialogTitle><DialogDescription>This reading points to the saved file, so you can check its source.</DialogDescription></DialogHeader>
      {evidence.isPending && <p role="status">Opening the source record...</p>}
      {evidence.error && <ErrorNotice error={evidence.error} title="The source record could not be opened" onRetry={() => { void evidence.refetch(); }} />}
      {evidence.data && <>
        <dl className="log-evidence"><dt>File</dt><dd>{evidence.data.source.filename}</dd><dt>Signal</dt><dd>{evidence.data.signal.name}</dd>
          <dt>Log time</dt><dd>{logTime(evidence.data.record.timestamp_us)}</dd><dt>Recorded value</dt><dd><pre>{evidence.data.record.value}</pre></dd>
          <dt>Read status</dt><dd>{evidence.data.record.quality}</dd></dl>
        <details className="log-file-details"><summary>Source reference</summary><dl className="log-evidence"><dt>Record</dt><dd>{evidence.data.record.ordinal}</dd>
          <dt>Byte location</dt><dd>{evidence.data.record.byte_offset}, length {evidence.data.record.byte_length}</dd>
          <dt>SHA-256</dt><dd><code>{evidence.data.source.sha256}</code></dd><dt>Metadata</dt><dd><pre>{evidence.data.record.metadata || 'None recorded'}</pre></dd></dl></details>
        <Button asChild variant="outline"><a href={logsApi.original(sessionId, evidence.data.signal.source ?? undefined)}>Download original log</a></Button>
      </>}
    </DialogContent>
  </Dialog>;
}

function Readings({ sessionId, selected }: { sessionId: string; selected: LogSignal }) {
  const [ordinal, setOrdinal] = useState<number | null>(null);
  const sourceButton = useRef<HTMLButtonElement | null>(null);
  const readings = useInfiniteQuery({ queryKey: ['log-readings', sessionId, selected.id], initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => logsApi.records(sessionId, selected.id, pageParam, signal),
    getNextPageParam: last => last.next_after ?? undefined });
  return <section className="log-readings" aria-label="Recorded readings">
    <div className="log-section-heading"><h2>{signalLabel(selected.name)}</h2><span>{selected.sample_count.toLocaleString()} readings</span></div>
    <p className="log-signal-path">{selected.name}</p>
    <p className="log-hint">Times use the log's own clock. Readings appear in recorded order.</p>
    <SignalTrend sessionId={sessionId} signalId={selected.id} />
    {readings.error && <ErrorNotice error={readings.error} title="Readings could not be loaded" onRetry={() => { void readings.refetch(); }} />}
    {readings.isPending && <p role="status">Loading readings...</p>}
    <Table><TableHeader><TableRow><TableHead>Robot time</TableHead><TableHead>Recorded value{selected.unit ? ` (${selected.unit})` : ''}</TableHead><TableHead><span className="sr-only">Source</span></TableHead></TableRow></TableHeader>
      <TableBody>{readings.data?.pages.flatMap(page => page.items).map(record => <TableRow key={record.ordinal}>
        <TableCell>{logTime(record.timestamp_us)}</TableCell><TableCell><span className="log-value">{record.value.length > 180 ? `${record.value.slice(0, 180)}...` : record.value}</span>
          {record.quality !== 'decoded' && <span className="log-quality">Could not fully read</span>}</TableCell>
        <TableCell><Button variant="ghost" size="sm" onClick={event => { sourceButton.current = event.currentTarget; setOrdinal(record.ordinal); }}>View source</Button></TableCell>
      </TableRow>)}</TableBody></Table>
    {readings.data?.pages[0]?.items.length === 0 && <p className="log-hint">No readings were recorded for this signal.</p>}
    {readings.hasNextPage && <Button variant="outline" disabled={readings.isFetchingNextPage} onClick={() => { void readings.fetchNextPage(); }}>More readings</Button>}
    {ordinal !== null && <SourceDialog sessionId={sessionId} ordinal={ordinal} onClose={() => setOrdinal(null)} returnFocus={() => sourceButton.current?.focus()} />}
  </section>;
}

function SignalBrowser({ source }: { source: ReadyImport }) {
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const signals = useInfiniteQuery({ queryKey: ['log-signals', source.id, deferredSearch], initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => logsApi.signals(source.id, deferredSearch, pageParam, signal),
    getNextPageParam: last => last.next_offset ?? undefined });
  const items = signals.data?.pages.flatMap(page => page.items) ?? [];
  const selected = items.find(signal => signal.id === selectedId) ?? items[0];
  return <div className="log-browser">
    <section className="log-signal-browser" aria-label="Recorded signals"><Label htmlFor="log-search">Find a recorded signal</Label>
      <Input id="log-search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search signals..." type="search" />
      {signals.error && <ErrorNotice error={signals.error} title="Signals could not be loaded" onRetry={() => { void signals.refetch(); }} />}
      {signals.isPending && <p role="status">Loading signals...</p>}
      {!signals.isPending && !items.length && <p className="log-hint">{search ? 'No signals match. Try a different search.' : 'This file contains no recorded signals.'}</p>}
      <div className="log-signal-list">{items.map(signal => <button type="button" key={signal.id} onClick={() => setSelectedId(signal.id)}
        className="log-signal-choice" aria-pressed={selected?.id === signal.id}>
        <span>{signalLabel(signal.name)}</span><small>{signal.name}</small></button>)}</div>
      {signals.hasNextPage && <Button variant="outline" onClick={() => { void signals.fetchNextPage(); }} disabled={signals.isFetchingNextPage}>More signals</Button>}
    </section>
    {selected && <Readings key={selected.id} sessionId={source.id} selected={selected} />}
  </div>;
}

function SavedLog({ source, intake, onRemoved, onBack }: { source: LogImport; intake: IntakeControls; onRemoved: () => void; onBack: () => void }) {
  const queryClient = useQueryClient();
  const [exploring, setExploring] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const cancel = useMutation({ mutationFn: () => logsApi.cancel(source.id), onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ['saved-log', source.id] }); } });
  const retry = useMutation({ mutationFn: () => logsApi.retry(source.id), onSuccess: queued => {
    cancel.reset();
    queryClient.setQueryData(['saved-log', source.id], queued);
    void queryClient.invalidateQueries({ queryKey: ['saved-logs'] });
  } });
  const retryImport = <Button variant="outline" disabled={retry.isPending} onClick={() => retry.mutate()}>Retry import</Button>;
  const remove = useMutation({ mutationFn: () => logsApi.remove(source.id), onSuccess: () => {
    clearReportDrafts(source.id);
    const reports = queryClient.getQueryData<AnalysisReport[]>(['analysis-reports', source.id]) ?? [];
    const opened = queryClient.getQueriesData<AnalysisReport>({ queryKey: ['analysis-report'] }).flatMap(([, report]) => report?.session_id === source.id ? [report] : []);
    const reportIds = new Set([...reports, ...opened].map(item => item.id));
    queryClient.removeQueries({ predicate: query => query.queryKey.some(value => typeof value === 'string' && (value === source.id || reportIds.has(value))) });
    void queryClient.invalidateQueries({ queryKey: ['saved-logs'] });
    void queryClient.invalidateQueries({ queryKey: ['headset-reports'] }); onRemoved();
  } });
  const fileContent = <><p>{(source.size_bytes / 1024).toFixed(1)} KB. Saved {new Date(source.created_at).toLocaleString()} on this computer.{source.status === 'ready' || source.status === 'partial' ? ` ${source.signal_count} signals and ${source.sample_count} recorded readings.` : ''}</p>
      <div className="log-actions">{source.files.length > 1 ? source.files.map(file => <Button key={file.role} variant="outline" asChild><a href={logsApi.original(source.id, file.role)}>Download {file.role === 'dslog' ? 'telemetry (.dslog)' : 'events (.dsevents)'}</a></Button>) : <Button variant="outline" asChild><a href={logsApi.original(source.id)}>Download original</a></Button>}
        {source.status !== 'queued' && source.status !== 'processing' && <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
          <AlertDialogTrigger asChild><Button variant="destructive" disabled={remove.isPending}>Remove saved log</Button></AlertDialogTrigger>
          <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Remove this saved log?</AlertDialogTitle><AlertDialogDescription>Debrief will remove {source.filename}, its saved reports, assignments, and review notes from this computer. Your original file stays where you chose it. This cannot be undone.</AlertDialogDescription></AlertDialogHeader>
            <AlertDialogFooter><AlertDialogCancel>Keep log</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => remove.mutate()}>Remove log and reports</AlertDialogAction></AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>}</div></>;
  let content;
  switch (source.status) {
    case 'queued': case 'processing':
      content = <div className="log-opening" role="status"><LoaderCircle className="animate-spin" /><h2>Opening your log...</h2><p>You can leave this page. Your log will be saved here when it is ready.</p>
        <Button variant="outline" onClick={() => cancel.mutate()} disabled={cancel.isPending || cancel.isSuccess}>Cancel import</Button></div>;
      break;
    case 'failed':
      content = <><Alert variant="destructive"><CircleAlert aria-hidden="true" /><AlertTitle>This log could not be opened</AlertTitle><AlertDescription>{source.message}</AlertDescription></Alert>{retryImport}</>;
      break;
    case 'cancelled':
      content = <><Alert variant="info"><Info aria-hidden="true" /><AlertTitle>Import cancelled</AlertTitle><AlertDescription>You can reopen the copy saved on this computer.</AlertDescription></Alert>{retryImport}</>;
      break;
    case 'ready': case 'partial':
      content = <>
        {source.warnings.length > 0 && <Alert variant="warning"><TriangleAlert aria-hidden="true" /><AlertTitle>Some data could not be read</AlertTitle><AlertDescription><ul className="list-disc ps-5">{source.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul></AlertDescription></Alert>}
        <LogAnalysis sessionId={source.id} intake={intake} sampleData={source.origin === 'sample'}>
          <details className="recorded-data" onToggle={event => setExploring(event.currentTarget.open)}><summary>Explore recorded data</summary>{exploring && <SignalBrowser source={source} />}</details>
          <OptionSection title="File information and options">{fileContent}</OptionSection>
        </LogAnalysis>
      </>;
      break;
    default: { const exhaustive: never = source; return exhaustive; }
  }
  return <section className="log-detail" aria-label="Saved robot log">
    <header className="report-header">
      <Button variant="ghost" size="icon" className="report-back" aria-label="All saved logs" title="All saved logs" onClick={onBack}><ArrowLeft /></Button>
      <div className="report-heading">
        <h1>{logTitle(source)}</h1>
        {(source.status === 'ready' || source.status === 'partial') && <p className="report-facts">
          <span className="log-ready" role="status" data-kind={source.origin === 'sample' ? 'sample' : 'saved'}>{source.origin === 'sample' ? <FlaskConical aria-hidden="true" /> : <Check aria-hidden="true" />}<span>{source.origin === 'sample' ? 'Sample log, for practice' : 'Your log is saved'}</span></span>
          {source.format === 'driver_station' && [
            source.started_at ? new Date(source.started_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : null, source.summary?.title ? source.filename : null,
            source.summary?.duration_seconds != null ? `${source.summary.duration_seconds.toLocaleString()} s recorded` : 'Event log',
          ].filter(Boolean).map(fact => <span key={fact}>{fact}</span>)}
        </p>}
        {(source.status === 'ready' || source.status === 'partial') && source.format === 'driver_station' && source.files.length === 1 && <p className="report-note">{source.files[0]?.role === 'dsevents'
          ? 'Events only. Battery voltage readings are not in this file. Brownouts are counted from Driver Station messages.'
          : 'Telemetry only. Robot messages and stack traces are unavailable. Debrief now reads .dsevents files.'}</p>}
      </div>
      <Button variant="outline" size="sm" className="report-upload" disabled={intake.busy} onClick={() => intake.files.current?.click()}><Upload data-icon="inline-start" />Choose another log</Button>
    </header>
    {content}
    {cancel.error && <ErrorNotice error={cancel.error} />}{retry.error && <ErrorNotice error={retry.error} />}{remove.error && <ErrorNotice error={remove.error} />}
    {source.status !== 'ready' && source.status !== 'partial' && <details className="log-file-details"><summary>File information and options</summary>{fileContent}</details>}
  </section>;
}

const STATUS = { ready: 'Ready to inspect', partial: 'Opened with some unreadable data', failed: 'Could not open', cancelled: 'Cancelled', queued: 'Opening...', processing: 'Opening...' } as const;

/** When the log was recorded and what its check found. A log with no check yet says where it stands. */
function savedFacts(source: LogImport): string {
  const ready = source.status === 'ready' || source.status === 'partial' ? source : null;
  const when = source.origin === 'sample' ? 'Practice data' : ready?.started_at ? startedAt(ready.started_at) : `Added ${new Date(source.created_at).toLocaleDateString()}`;
  return [when, ready?.summary?.title ? source.filename : null, ready?.result ? resultLabel(ready.result) : STATUS[source.status],
    ready?.result && source.status === 'partial' ? 'some data could not be read' : null].filter(Boolean).join(' · ');
}

/** One saved log: open it, or delete it with its results after a confirmation. */
function SavedLogRow({ source, onOpen }: { source: LogImport; onOpen: () => void }) {
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const busy = source.status === 'queued' || source.status === 'processing';
  const remove = useMutation({ mutationFn: () => logsApi.remove(source.id), onSuccess: () => {
    clearReportDrafts(source.id);
    queryClient.removeQueries({ predicate: query => query.queryKey.includes(source.id) });
    void queryClient.invalidateQueries({ queryKey: ['saved-logs'] });
    void queryClient.invalidateQueries({ queryKey: ['headset-reports'] });
  } });
  const titleId = `saved-log-${source.id}`;
  return <li className="log-history-row">
    <button type="button" className="log-history-item" onClick={onOpen}><FileText aria-hidden="true" /><span id={titleId}>{logTitle(source)}
      <small>{savedFacts(source)}</small></span></button>
    <AlertDialog open={confirm} onOpenChange={setConfirm}>
      <AlertDialogTrigger asChild><Button variant="ghost" size="icon" className="log-history-delete" aria-label="Delete" aria-describedby={titleId}
        title={busy ? 'Wait for the log to open, or cancel it, before deleting it.' : 'Delete this log and its results'} disabled={busy || remove.isPending}><Trash2 /></Button></AlertDialogTrigger>
      <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Delete {logTitle(source)}?</AlertDialogTitle>
        <AlertDialogDescription>Debrief removes this log, its saved results, assignments, and review notes from this computer. Your original file stays where you chose it. This cannot be undone.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>Keep log</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => remove.mutate()}>Delete log and results</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    {remove.error && <ErrorNotice error={remove.error} />}
  </li>;
}

/** A log that is still opening, or opened moments ago and is having its first check. */
function isSettling(item: LogImport): boolean {
  if (item.status === 'queued' || item.status === 'processing') return true;
  return (item.status === 'ready' || item.status === 'partial') && !item.result && Date.now() - Date.parse(item.created_at) < 60_000;
}

export function LogWorkspace() {
  const [parameters, setParameters] = useSearchParams();
  const parsedId = z.uuid().safeParse(parameters.get('log'));
  const selectedId = parsedId.success ? parsedId.data : null;
  const recent = useInfiniteQuery({ queryKey: ['saved-logs'], initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => logsApi.list(pageParam, signal), getNextPageParam: last => last.next_offset ?? undefined,
    refetchInterval: query => query.state.data?.pages.some(page => page.items.some(isSettling)) ? 1500 : false });
  const selected = useQuery({ queryKey: ['saved-log', selectedId], enabled: selectedId !== null,
    queryFn: ({ signal }) => { if (selectedId === null) throw new Error('Choose a saved log.'); return logsApi.get(selectedId, signal); },
    refetchInterval: query => query.state.data?.status === 'queued' || query.state.data?.status === 'processing' ? 1500 : false });
  function choose(id: string | null) {
    setParameters(previous => {
      const next = new URLSearchParams(previous);
      if (id) next.set('log', id); else next.delete('log');
      next.delete('report');
      next.delete('step');
      return next;
    });
  }
  const intake = useIntake(choose);
  const station = useStationLogs(selectedId === null);
  const ai = useAIDefault();
  const connection = ai.data?.state === 'ready' ? ai.data.connection : null;
  // The whole page accepts a drop, so a log or CAD can be added from any screen.
  const accept = intake.accept;
  const drop = useFileDrop({ disabled: intake.busy, onDrop: intake.drop });
  const history = recent.data?.pages.flatMap(page => page.items) ?? [];
  return <main id="main-content" tabIndex={-1} className="workspace logs-workspace" data-home={!selectedId} data-dragging={drop.dragging} {...drop.handlers}>
    <div className="workspace-heading" hidden={Boolean(selectedId && selected.data)}>
      {selectedId ? selected.data ? null : <Button variant="ghost" className="log-back" onClick={() => choose(null)}><ArrowLeft data-icon="inline-start" />All saved logs</Button> : (
        <div className="flex flex-col gap-4 w-full">
          <div className="workspace-title">
            <h1>Check your robot</h1>
            <p>Find possible problems and see which parts to check.</p>
          </div>
        </div>
      )}
    </div>
    <input ref={intake.files} className="sr-only" tabIndex={-1} type="file" multiple accept={INTAKE_ACCEPT} aria-label="Choose robot log or CAD files"
      onChange={event => { accept(fromList(event.target.files ?? [])); event.target.value = ''; }} />
    <input ref={intake.folder} className="sr-only" tabIndex={-1} type="file" multiple {...{ webkitdirectory: '', directory: '' }} aria-label="Choose robot CAD export folder"
      onChange={event => { accept(fromList(event.target.files ?? [])); event.target.value = ''; }} />
    {recent.error && <ErrorNotice error={recent.error} title="Saved logs could not be loaded" onRetry={() => { void recent.refetch(); }} />}
    {intake.problem && <ErrorNotice error={intake.problem} title="Choose a different file" />}
    {intake.log.error && <ErrorNotice error={intake.log.error} title="Your log could not be saved" />}
    {selectedId && intake.cad.error && <ErrorNotice error={intake.cad.error} title="Your CAD could not be saved" />}
    {selectedId && intake.cad.isPending && <p className="log-saving" role="status"><LoaderCircle className="animate-spin" aria-hidden="true" />Saving your robot model...</p>}
    {intake.log.isPending && <p className="log-saving" role="status"><LoaderCircle className="animate-spin" />Saving your log...</p>}
    {selectedId ? <>
      {selected.error && <ErrorNotice error={selected.error} title="This saved log could not be opened" onRetry={() => { void selected.refetch(); }} />}
      {selected.isPending && <p role="status">Opening the saved log...</p>}
      {selected.data && <SavedLog key={selected.data.id} source={selected.data} intake={intake} onRemoved={() => choose(null)} onBack={() => choose(null)} />}
    </> : <>
      <StationLogs logs={station} intake={intake} />
      <Intake intake={intake} dragging={drop.dragging} secondary={station.items.length > 0} />
      {recent.isPending && <p className="log-hint" role="status">Looking for saved logs...</p>}
      {history.length > 0 && <section className="log-history" aria-labelledby="saved-logs-title">
        <h2 id="saved-logs-title"><History aria-hidden="true" />Saved logs</h2>
        <ul>{history.map(source => <SavedLogRow key={source.id} source={source} onOpen={() => choose(source.id)} />)}</ul>
        {recent.hasNextPage && <Button variant="outline" disabled={recent.isFetchingNextPage} onClick={() => { void recent.fetchNextPage(); }}>More saved logs</Button>}
      </section>}
    </>}
    <p className="log-privacy"><Lock aria-hidden="true" /><span>Your files stay on this computer.{connection ? connection.usage_source === 'local' ? ' AI runs on this computer, so nothing is sent anywhere.' : ` ${connection.name} receives decoded readings, part names, and your robot description from the logs you open.` : ''}</span></p>
  </main>;
}
