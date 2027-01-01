import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { headsetApi } from '../services/headset';
import type { VRLibrary } from '../types/vr';
import { BootScreen } from './BootScreen';
import { BrandMark } from './BrandMark';
import { ErrorNotice } from './ErrorNotice';
import { HeadsetWorkspace, type HeadsetTarget } from './HeadsetWorkspace';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Field, FieldGroup, FieldLabel } from './ui/field';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from './ui/empty';

function PairForm({ onPaired }: { onPaired: () => Promise<unknown> }) {
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit() {
    if (!/^\d{3} ?\d{3}$/.test(code.trim())) { setProblem('Enter the six digits shown on your computer.'); return; }
    setBusy(true); setProblem(null);
    try {
      await headsetApi.pair(code.trim());
      await onPaired();
    } catch (error) { setProblem(error instanceof Error ? error.message : 'This headset could not be paired.'); }
    finally { setBusy(false); }
  }
  return <form noValidate onSubmit={event => { event.preventDefault(); void submit(); }} aria-label="Pair this headset">
    <FieldGroup><Field data-invalid={problem !== null}>
      <FieldLabel htmlFor="pairing-code">Code from your computer</FieldLabel>
      <Input id="pairing-code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={code} aria-invalid={problem !== null}
        aria-describedby={problem ? 'pairing-problem' : undefined} onChange={event => setCode(event.target.value)} />
      {problem && <p id="pairing-problem" role="alert" className="log-hint">{problem}</p>}
    </Field><Button type="submit" disabled={busy}>{busy ? 'Pairing...' : 'Pair this headset'}</Button></FieldGroup>
  </form>;
}

/** The one-time part of the link a computer opens on a headset over USB. */
function linkTicket(): string | null {
  return new URLSearchParams(window.location.hash.slice(1)).get('usb');
}

export function HeadsetPage() {
  const [parameters, setParameters] = useSearchParams();
  const client = useQueryClient();
  const me = useQuery({ queryKey: ['headset-me'], queryFn: ({ signal }) => headsetApi.me(signal), retry: false, refetchInterval: 30_000 });
  const [ticket] = useState(linkTicket);
  // A query rather than an effect, so the one-time ticket is only ever sent once.
  const link = useQuery({ queryKey: ['headset-link', ticket], enabled: ticket !== null && me.data?.paired === false,
    retry: false, staleTime: Infinity, gcTime: Infinity, queryFn: async () => {
      await headsetApi.pairUsb(ticket ?? '');
      const result = await me.refetch();
      if (!result.data?.paired) throw new Error('This browser did not keep the pairing. Allow cookies for this page, then try again.');
      return true;
    } });
  // The ticket is spent; keep it out of the address bar and history.
  useEffect(() => {
    if (ticket) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  }, [ticket]);
  const cable = window.location.hostname === 'localhost' && me.data?.local === false;
  const connecting = ticket !== null && me.data?.paired === false && !link.error;
  const reports = useQuery({ queryKey: ['headset-reports'], enabled: me.data?.paired === true,
    queryFn: ({ signal }) => headsetApi.reports(signal), refetchInterval: 15_000 });
  // The headset chooses a log's latest report. Detailed revision history stays in the computer tools.
  const latestReports = useMemo(() => {
    const seen = new Set<string>();
    return (reports.data ?? []).filter(report => {
      if (seen.has(report.session_id)) return false;
      seen.add(report.session_id); return true;
    });
  }, [reports.data]);
  const shown = useQuery({ queryKey: ['headset-shown'], enabled: me.data?.paired === true && !me.data.local,
    refetchInterval: 3000, refetchIntervalInBackground: true, queryFn: ({ signal }) => headsetApi.shown(signal) });
  const seen = useRef<number | null>(null);
  const refetchReports = reports.refetch;
  useEffect(() => {
    if (!shown.data) return;
    // The first answer is what was sent before this page opened; only later ones are requests.
    const asked = seen.current !== null && seen.current !== shown.data.sequence;
    seen.current = shown.data.sequence;
    if (!asked || !shown.data.report_id) return;
    void refetchReports();
    setParameters({ report: shown.data.report_id });
  }, [shown.data, refetchReports, setParameters]);
  const signOut = useMutation({ mutationFn: headsetApi.signOut, onSuccess: async () => {
    client.removeQueries({ queryKey: ['headset-reports'] });
    client.removeQueries({ queryKey: ['analysis-report'] });
    await me.refetch();
  } });
  const chosen = z.uuid().safeParse(parameters.get('report'));
  const practice = parameters.get('demo') === '1';
  const target: HeadsetTarget | null = practice ? { kind: 'practice' } : chosen.success ? { kind: 'report', id: chosen.data } : null;
  const library: VRLibrary = reports.error ? { kind: 'error', message: reports.error.message }
    : reports.data ? { kind: 'ready', selectedId: chosen.success && !practice ? chosen.data : null,
      reports: latestReports.map(item => ({ id: item.id, title: item.title ?? item.filename,
        summary: `${new Date(item.created_at).toLocaleString()}\n${item.findings} ${item.findings === 1 ? 'finding' : 'findings'}${item.sample_data ? '\nSample log, for practice' : '\nSaved robot log'}` })) }
      : { kind: 'loading' };
  useEffect(() => { document.title = 'Headset | Debrief'; }, []);
  return <main className="headset-page" id="main-content" tabIndex={-1}>
    <div className="headset-brand"><BrandMark /><span>Debrief</span></div>
    <h1>Debrief on your headset</h1>
    {me.isPending && <BootScreen />}
    {me.error && <ErrorNotice error={me.error} title="Debrief could not be reached" onRetry={() => { void me.refetch(); }} />}
    {connecting && <p role="status">Connecting this headset...</p>}
    {me.data && !me.data.paired && !connecting && cable && <>
      {link.error && <ErrorNotice error={link.error} title="This headset could not be connected" />}
      <p className="headset-lead">On your computer, open Review in VR and press Open on headset.</p>
    </>}
    {me.data && !me.data.paired && !connecting && !cable && <>
      <p className="headset-lead">On your computer, open Review in VR, choose Wi-Fi, and turn on headset access. Enter its code here to connect.</p>
      <PairForm onPaired={async () => {
        const result = await me.refetch();
        if (!result.data?.paired) throw new Error('This browser did not keep the pairing. Allow cookies for this page, then try a new code.');
      }} />
    </>}
    {me.data?.paired && target && <HeadsetWorkspace target={target} reports={reports.data ?? []} library={library} local={me.data.local}
      onReport={id => setParameters({ report: id })} onPractice={() => setParameters({ demo: '1' })}
      onRefresh={() => { void reports.refetch(); }} onBack={() => setParameters({})} />}
    {me.data?.paired && !target && <>
      <p className="headset-lead">Choose a report, then Enter VR. Your findings, evidence, and robot controls stay in the headset.</p>
      {parameters.has('report') && !chosen.success && <p role="alert" className="log-hint">This report link is invalid. Choose a saved report below.</p>}
      {reports.isPending && <p role="status">Loading saved reports...</p>}
      {reports.error && <ErrorNotice error={reports.error} title="Saved reports could not be loaded" onRetry={() => { void reports.refetch(); }} />}
      {reports.data?.length === 0 && <Empty><EmptyHeader><EmptyTitle>No saved reports yet</EmptyTitle>
        <EmptyDescription>Open a robot log on your computer first, or try the practice robot below.</EmptyDescription></EmptyHeader></Empty>}
      <ul className="headset-reports" aria-label="Saved reports">{latestReports.map(item => <li key={item.id}>
        <Button variant="outline" onClick={() => setParameters({ report: item.id })}>
          <span>{item.title ?? item.filename}<small>{item.title ? `${item.filename} · ` : ''}{new Date(item.created_at).toLocaleString()} · {item.findings} {item.findings === 1 ? 'finding' : 'findings'}{item.sample_data ? ' · sample' : ''}</small></span>
        </Button></li>)}</ul>
      <Button variant="outline" onClick={() => setParameters({ demo: '1' })}>Try the practice robot</Button>
      {me.data.local ? <Button variant="ghost" asChild><Link to="/">Computer setup</Link></Button>
        : <Button variant="ghost" disabled={signOut.isPending} onClick={() => signOut.mutate()}>Unpair this headset</Button>}
      {signOut.error && <ErrorNotice error={signOut.error} title="This headset could not be unpaired" />}
    </>}
  </main>;
}
