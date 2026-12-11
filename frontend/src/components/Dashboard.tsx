import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { ArrowLeft, Check, CircleHelp, Headset, Lock, Menu, Monitor, Moon, Plug, RotateCcw, Settings2, Sparkles, Sun, X } from 'lucide-react';
import type { RobotSceneController } from '../aframe/RobotSceneController';
import { useDiagnostics } from '../services/useDiagnostics';
import { AISetupContext, useAIDefault } from '../hooks/useAI';
import { useTheme } from '../hooks/useTheme';
import { useWorkflow } from '../hooks/useWorkflow';
import { BrandMark } from './BrandMark';
import { analysisApi } from '../services/analysis';
import { sceneReport } from '../services/sceneReport';
import type { ComponentMap, ConnectionState, ModelState, NodeInfo, SelectedObject, XRState, InspectionState, RenderStats } from '../types/viewer';
import { RobotViewer } from './LazyRobotViewer';
import { DiagnosticPanel } from './DiagnosticPanel';
import { ComponentInspector } from './ComponentInspector';
import { ErrorNotice, LogWorkspace } from './LogWorkspace';
import { ReportView } from './ReportView';
import { BindingDialog } from './BindingDialog';
import { AISettings } from './AISettings';
import { HeadsetHome } from './HeadsetHome';
import { ReportRobot } from './ReportRobot';
import { OnboardingModal } from './OnboardingModal';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';

function Brand() {
  return <div className="brand"><div className="brand-symbol"><BrandMark /></div>
    <div><span>Debrief</span></div></div>;
}

export function Dashboard() {
  const [parameters, setParameters] = useSearchParams();
  const appearance = useTheme();
  const ai = useAIDefault();
  const workflow = useWorkflow();
  const requestedView = parameters.get('view');
  // Existing saved-log, setup, and OAuth links still open their computer workflow directly.
  const view = requestedView === 'robot' ? 'robot' : requestedView === 'vr' ? 'vr'
    : 'logs';
  const workspaceRoute = `${view}:${parameters.get('log') ?? ''}`;
  const previousWorkspaceRoute = useRef(workspaceRoute);
  useEffect(() => {
    document.title = `${view === 'robot' ? 'Robot inspection' : view === 'logs' ? 'Robot logs' : 'Headset workspace'} | Debrief`;
    if (previousWorkspaceRoute.current !== workspaceRoute) {
      document.getElementById('main-content')?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
    previousWorkspaceRoute.current = workspaceRoute;
  }, [view, workspaceRoute]);
  const client = useQueryClient();
  const parsedReportId = z.uuid().safeParse(parameters.get('report'));
  const reportId = parsedReportId.success ? parsedReportId.data : null;
  const diagnostics = useDiagnostics(view === 'robot' && reportId === null);
  const controllerRef = useRef<RobotSceneController | null>(null);
  const applied = useRef('');
  const [modelState, setModelState] = useState<ModelState>({ kind: 'loading', message: 'Preparing your robot...' });
  const [xrState, setXRState] = useState<XRState>({ kind: 'checking' });
  const [selection, setSelection] = useState<SelectedObject | null>(null);
  const [nodes, setNodes] = useState<NodeInfo[]>([]);
  const [map, setMap] = useState<ComponentMap | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedFaultId, setSelectedFaultId] = useState<string | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  // First launch opens setup itself; the guided tour remains available from the sidebar.
  const [showParts, setShowParts] = useState(false);
  const [showDemos, setShowDemos] = useState(false);
  const [showAI, setShowAI] = useState(parameters.get('ai') === 'settings' || parameters.get('ai') === 'connected');
  const aiSetup = useMemo(() => ({ open: () => setShowAI(true) }), []);
  useEffect(() => {
    // Returning from ChatGPT sign-in: the new connection is chosen on the server, so drop its markers.
    if (parameters.get('ai') !== 'connected' && !parameters.has('connection')) return;
    setParameters(previous => { const next = new URLSearchParams(previous); if (!next.has('view')) next.set('view', 'logs'); if (next.get('ai') === 'connected') next.delete('ai'); next.delete('connection'); return next; }, { replace: true });
  }, [parameters, setParameters]);
  const [bindingSignal, setBindingSignal] = useState<number | null>(null);
  const [atTime, setAtTime] = useState<number | null>(null);
  const [waitingJob, setWaitingJob] = useState<string | null>(null);
  const [inspection, setInspection] = useState<InspectionState>({ isolated: false, hiddenMeshes: 0, quality: 'balanced' });
  const [stats, setStats] = useState<RenderStats | null>(null);
  const realReport = useQuery({ queryKey: ['analysis-report', reportId], enabled: view === 'robot' && reportId !== null,
    queryFn: ({ signal }) => { if (!reportId) throw new Error('Choose a saved report.'); return analysisApi.report(reportId, signal); } });
  const identity = useQuery({ queryKey: ['robot-model'], queryFn: ({ signal }) => analysisApi.model(signal), enabled: view === 'robot' && reportId !== null,
    refetchInterval: view === 'robot' && reportId !== null ? 10000 : false });
  const modelKind = modelState.kind === 'ready' ? modelState.modelKind : null;
  const ready = modelState.kind === 'ready';
  const mappingsCurrent = Boolean(realReport.data?.revision && map && identity.data
    && realReport.data.revision.model_fingerprint === identity.data.fingerprint
    && identity.data.kind === modelKind
    && realReport.data.revision.hierarchy_key === (map.cad_hierarchy_key ?? 'placeholder'));
  const viewerReport = reportId ? realReport.data ? sceneReport(realReport.data, mappingsCurrent, atTime) : null : diagnostics.report;
  const connection: ConnectionState = reportId ? realReport.error ? 'disconnected' : realReport.data ? 'connected' : 'connecting' : diagnostics.connection;
  const pendingJob = useQuery({ queryKey: ['recheck-job', waitingJob], enabled: waitingJob !== null,
    queryFn: ({ signal }) => { if (!waitingJob) throw new Error('No check is running.'); return analysisApi.job(waitingJob, signal); },
    refetchInterval: query => query.state.data?.status === 'queued' || query.state.data?.status === 'processing' ? 1000 : false });
  useEffect(() => {
    const result = pendingJob.data;
    if (result?.report_id && result.report_id !== reportId) {
      setParameters(previous => { const next = new URLSearchParams(previous); next.set('report', result.report_id ?? ''); return next; });
      setWaitingJob(null); applied.current = ''; setAtTime(null);
    } else if (result?.status === 'failed' || result?.status === 'cancelled') {
      setNotice(result.message ?? 'The check stopped. Your original log remains saved.'); setWaitingJob(null);
    }
  }, [pendingJob.data, reportId, setParameters]);
  useEffect(() => {
    const revision = realReport.data?.revision;
    if (!mappingsCurrent || !revision || !map) return;
    const signature = `${realReport.data?.id}:${modelKind}:${map.cad_hierarchy_key}`;
    if (applied.current === signature) return;
    applied.current = signature;
    const components = revision.components.map(saved => {
      const existing = map.components.find(item => item.id === saved.id);
      return { ...saved, subsystem: existing?.subsystem ?? 'Robot', description: existing?.description ?? '', mapping_note: 'Confirmed for this saved report.' };
    });
    controllerRef.current?.setComponentMap({ ...map, components });
  }, [mappingsCurrent, realReport.data, map, modelKind]);
  const recheck = useMutation({ mutationFn: (revisionId: string) => {
    if (!realReport.data) throw new Error('Choose a saved report first.');
    return analysisApi.run(realReport.data.session_id, { revision_id: revisionId, allow_external: false, max_calls: 4, time_budget_seconds: 90 }, crypto.randomUUID());
  }, onSuccess: result => { setWaitingJob(result.id); setBindingSignal(null); void client.invalidateQueries({ queryKey: ['robot-revisions'] }); } });

  const requestedFinding = parameters.get('finding');
  useEffect(() => {
    if (view !== 'robot' || !ready || !mappingsCurrent) return;
    const finding = realReport.data?.findings.find(item => item.id === requestedFinding) ?? realReport.data?.findings[0];
    const component = finding?.components[0];
    if (component) controllerRef.current?.selectComponent(component.id, true);
  }, [view, ready, mappingsCurrent, realReport.data, requestedFinding]);
  function rememberFault(id: string) {
    setSelectedFaultId(id);
    if (reportId && parameters.get('finding') !== id) setParameters(previous => { const next = new URLSearchParams(previous); next.set('finding', id); return next; }, { replace: true });
  }

  function selectFault(id: string) {
    const baseId = id.split('::')[0] ?? id;
    const finding = viewerReport?.findings.find(candidate => candidate.id === id || candidate.id.startsWith(`${baseId}::`));
    if (!finding) return;
    rememberFault(baseId);
    if (finding.component_id) controllerRef.current?.selectComponent(finding.component_id, true);
  }
  async function activateScenario(id: string) {
    if (reportId) return;
    const report = await diagnostics.activate(id);
    if (!report) return;
    const finding = report.findings[0];
    setSelectedFaultId(finding?.id ?? null);
    if (finding) controllerRef.current?.selectComponent(finding.component_id);
    else controllerRef.current?.clearSelection();
  }
  function onSelection(next: SelectedObject | null) {
    setSelection(next);
    const fault = viewerReport?.findings.find(candidate => candidate.component_id === next?.componentId);
    if (fault) rememberFault(fault.id.split('::')[0] ?? fault.id);
  }
  const navigating = useRef(false);
  function changeView(next: 'vr' | 'logs' | 'robot') {
    navigating.current = mobileMenuOpen;
    setParameters(previous => { const value = new URLSearchParams(previous); value.set('view', next); return value; });
    setMobileMenuOpen(false);
  }
  const navigationTrigger = useRef<HTMLElement | null>(null);
  function openPanel(panel: 'settings' | 'help' | 'tour' | 'ai') {
    navigationTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setMobileMenuOpen(false);
    if (panel === 'settings') setShowSettings(true);
    if (panel === 'help') setShowHelp(true);
    if (panel === 'tour') setShowOnboarding(true);
    if (panel === 'ai') setShowAI(true);
  }
  function restoreNavigationFocus(event: Event) {
    event.preventDefault();
    const trigger = navigationTrigger.current;
    if (trigger?.isConnected) trigger.focus();
    else document.querySelector<HTMLButtonElement>('.mobile-menu')?.focus();
  }
  const hasLog = z.uuid().safeParse(parameters.get('log')).success;
  // Robot inspection is a side tool, not one of the three steps, unless it shows a saved report.
  const stage = view === 'vr' ? 3 : view === 'logs' ? (hasLog ? 2 : 1) : reportId ? 2 : null;
  const canFind = hasLog || Boolean(reportId) || Boolean(workflow.latest);
  const vrLocked = workflow.pending || workflow.vrNeeds !== null;
  function findOnRobot() {
    // The log that is already open stays; otherwise the most recently checked one opens.
    const latest = workflow.latest;
    if (hasLog || reportId || !latest) { changeView('logs'); return; }
    setParameters({ view: 'logs', log: latest.session_id, report: latest.id });
    setMobileMenuOpen(false);
  }
  const steps = [
    { number: 1, title: 'Check a log', hint: 'Upload and read the recorded events', locked: false, done: Boolean(workflow.latest),
      open: () => { setParameters({ view: 'logs' }); setMobileMenuOpen(false); } },
    { number: 2, title: 'Find it on the robot', hint: canFind || workflow.pending ? 'Review findings beside your CAD' : 'Check a log first',
      locked: !canFind, done: stage === 3 && canFind, open: findOnRobot },
    { number: 3, title: 'Review in VR', hint: workflow.vrNeeds && !workflow.pending ? workflow.vrNeeds : 'Pair a headset and open a report',
      locked: vrLocked, done: false, open: () => changeView('vr') },
  ];
  const navigation = <>
    <nav className="workspace-nav" aria-label="Workspace">
      <ol className="workflow-path">{steps.map(step => {
        const state = stage === step.number ? 'current' : step.locked ? 'locked' : step.done ? 'done' : 'upcoming';
        return <li key={step.number} data-state={state}>
          <button type="button" aria-current={state === 'current' ? 'step' : undefined} disabled={step.locked && state !== 'current'} onClick={step.open}>
            <span className="workflow-number" aria-hidden="true">{state === 'done' ? <Check /> : state === 'locked' ? <Lock /> : step.number}</span>
            <span>{step.title}<small>{step.hint}</small></span>
          </button>
        </li>;
      })}</ol>
      <div className="sidebar-tools"><Button variant="ghost" onClick={() => { setParameters({ setup: '1' }); setMobileMenuOpen(false); }}><Plug data-icon="inline-start" />Robot setup</Button>
      <Button variant="ghost" aria-current={view === 'robot' ? 'page' : undefined} onClick={() => changeView('robot')}><Headset data-icon="inline-start" />Robot inspection</Button></div>
    </nav>
    <div className="header-actions">
      <Button variant="ghost" onClick={() => openPanel('help')}><CircleHelp data-icon="inline-start" />Help & references</Button>
      <Button className="header-tour" variant="ghost" onClick={() => openPanel('tour')}><Sparkles data-icon="inline-start" />Tour</Button>
      <Button className="sidebar-settings" variant="ghost" onClick={() => openPanel('settings')}><Settings2 data-icon="inline-start" />Settings</Button>
      <Button className="header-ai" variant="ghost" onClick={() => openPanel('ai')}><Plug data-icon="inline-start" />AI setup<span className="ai-dot" data-state={ai.data?.state === 'ready' ? 'ready' : 'off'} aria-hidden="true" /></Button>
      <p className="ai-line" aria-hidden="true">{ai.data?.state === 'ready' ? <><span>{ai.data.connection?.name}</span><span className="ai-model">{ai.data.model_id}</span></> : <span>AI not connected</span>}</p>
    </div>
  </>;
  const visibleReport = realReport.data && atTime !== null ? { ...realReport.data, findings: realReport.data.findings.filter(item => item.start_us <= atTime && item.end_us >= atTime) } : realReport.data;
  return <AISetupContext.Provider value={aiSetup}><div className="app-shell"><a className="skip-link" href="#main-content">Skip to main content</a>
    <header className="app-sidebar">
      <button type="button" className="brand-home" onClick={() => setParameters({})}><Brand /><span className="sr-only"> home</span></button>
      <Button className="mobile-menu" variant="outline" onClick={() => setMobileMenuOpen(true)}><Menu data-icon="inline-start" />Menu</Button>
      <Button className="mobile-ai header-ai" aria-label="AI setup" variant="outline" onClick={() => setShowAI(true)}><Plug data-icon="inline-start" /></Button>
      <div className="sidebar-content">{navigation}</div>
      {view === 'robot' && <div className="inspection-status">
        <span className={`connection-status ${connection}`}><span className="status-dot" />{connection === 'connected' ? 'Backend connected' : connection === 'connecting' ? 'Connecting...' : 'Backend offline'}</span>
        <span className="mode-badge">{reportId ? realReport.data?.sample_data ? 'Practice log' : 'Saved log report' : 'Simulation mode'}</span>
        {!reportId && <Button className="header-vr" variant="outline" disabled={xrState.kind !== 'available' || !ready} title={xrState.kind === 'unavailable' ? xrState.reason : 'Enter immersive VR'} onClick={() => { void controllerRef.current?.enterVR(); }}><Headset data-icon="inline-start" />Enter VR</Button>}
      </div>}
    </header>
    <div className="app-main">
    {view === 'vr' ? <HeadsetHome needs={workflow.vrNeeds} pending={workflow.pending} /> : view === 'logs' ? <LogWorkspace /> : reportId ? <main id="main-content" tabIndex={-1} className="workspace focused-results">
      <Button variant="ghost" className="inspection-back" onClick={() => changeView('logs')}><ArrowLeft data-icon="inline-start" />Back to log report</Button>
      {realReport.isPending && <p role="status">Opening your saved results...</p>}
      {realReport.error && <ErrorNotice error={realReport.error} title="The report could not be opened" onRetry={() => { void realReport.refetch(); }} />}
      {realReport.data && <><h1>{realReport.data.filename}</h1><ReportRobot key={realReport.data.id} report={realReport.data} /></>}
    </main> : <main id="main-content" tabIndex={-1} className="workspace simple-inspection">
      {reportId && <Button variant="ghost" className="inspection-back" onClick={() => changeView('logs')}><ArrowLeft data-icon="inline-start" />Back to log report</Button>}
      <div className="workspace-heading"><div className="workspace-title"><h1>Robot inspection</h1><p>Select a problem or click a part to take a closer look.</p></div>
        <div className="inspection-actions"><Button variant="outline" aria-expanded={showParts} aria-controls="part-browser" onClick={() => setShowParts(value => !value)}>Find a part</Button>
          {!reportId && <Button variant="ghost" aria-expanded={showDemos} onClick={() => setShowDemos(value => !value)}>Demo problems</Button>}</div></div>
      {!reportId && diagnostics.error && <div className="notice error-notice" role="alert"><span>{diagnostics.error} Keep Debrief open, then reconnect.</span><Button variant="ghost" onClick={() => { void diagnostics.refresh(); }}>Reconnect</Button></div>}
      {notice && <div className="notice" role="status"><span>{notice}</span><button className="icon-button" aria-label="Dismiss notice" onClick={() => setNotice(null)}><X size={15} /></button></div>}
      {realReport.error && <ErrorNotice error={realReport.error} title="The saved report could not be opened" onRetry={() => { void realReport.refetch(); }} />}
      {recheck.error && <ErrorNotice error={recheck.error} title="The assignment was saved, but checks could not start" onRetry={() => { if (recheck.variables) recheck.mutate(recheck.variables); }} />}
      {pendingJob.error && <ErrorNotice error={pendingJob.error} title="Check progress could not be loaded" onRetry={() => { void pendingJob.refetch(); }} />}
      {recheck.isPending && <p role="status" className="log-hint">Assignment saved. Starting the new checks...</p>}
      {waitingJob && <p role="status" className="log-hint">Checking the log with your confirmed assignments...</p>}
      {realReport.data?.revision && !mappingsCurrent && ready && <p role="status" className="log-hint">The saved assignments do not match this model. Confirm them again before locating findings.</p>}
      {realReport.data && <details className="report-time"><summary>Findings at a specific time</summary><label htmlFor="report-time">Robot time</label><input id="report-time" type="range" min={0} max={Math.max(...realReport.data.findings.map(item => item.end_us), 1)} value={atTime ?? 0} aria-valuetext={atTime === null ? 'All findings' : `${(atTime / 1_000_000).toFixed(3)} seconds`} onChange={event => setAtTime(Number(event.target.value))} /><Button variant="ghost" onClick={() => setAtTime(null)}>Show all times</Button><p className="log-hint">{atTime === null ? 'Showing all findings' : `${(atTime / 1_000_000).toFixed(3)} seconds in the robot log`}</p></details>}
      <div className="dashboard-grid"><div className="main-column">
        <RobotViewer controllerRef={controllerRef} report={viewerReport} scenarios={reportId ? [] : diagnostics.scenarios} connection={connection}
          inspection={inspection} stats={stats} onInspection={setInspection} onPerformance={setStats}
          busy={reportId ? Boolean(waitingJob) : diagnostics.busy} modelState={modelState} selection={selection}
          onModelState={state => { if (state.kind === 'loading') applied.current = ''; setModelState(state); }} onSelection={onSelection}
          onXRState={setXRState} onNotice={setNotice} onHierarchy={(nextNodes, nextMap) => { setNodes(nextNodes); setMap(nextMap); }}
          onScenario={id => { void activateScenario(id); }} onClearFaults={() => { if (!reportId) void activateScenario('healthy'); }} onFault={selectFault} />
        {!reportId && showDemos && <section className="demo-controls panel" aria-label="Demonstration controls"><div className="demo-controls-heading"><div><h2>Try a demo problem</h2><p>Practice finding a problem on the robot.</p></div><span className="demo-label">Demo data only</span></div>
          <div className="scenario-buttons">{diagnostics.scenarios.filter(scenario => scenario.id !== 'healthy').map(scenario => <button key={scenario.id} disabled={diagnostics.busy || !ready} aria-pressed={diagnostics.report?.scenario_id === scenario.id} className="scenario-button" onClick={() => { void activateScenario(scenario.id); }}>{scenario.name}</button>)}
            <button className="clear-faults-button" disabled={diagnostics.busy || !diagnostics.report?.findings.length} onClick={() => { void activateScenario('healthy'); }}><RotateCcw size={15} />Clear faults</button></div>
        </section>}
        {selection && !showParts && <div className="selected-part-summary"><p>Selected: {selection.name}</p><Button variant="ghost" onClick={() => setShowParts(true)}>Part details</Button></div>}
      </div>{reportId ? <aside className="real-report-panel panel" aria-label="Diagnostics">{realReport.isPending ? <p role="status" className="log-hint">Opening your saved report...</p> : visibleReport && <ReportView key={visibleReport.id} report={visibleReport} selectedId={requestedFinding} onSelect={selectFault} showRobotLink={false} timeFiltered={atTime !== null} onAssign={signalId => setBindingSignal(signalId)} />}</aside>
        : <DiagnosticPanel report={diagnostics.report} connection={diagnostics.connection} selectedFaultId={selectedFaultId} onFault={selectFault} />}</div>
      {showParts && <div id="part-browser"><ComponentInspector nodes={nodes} map={map} selection={selection} findings={viewerReport?.findings.flatMap(item => item.component_id ? [{ ...item, component_id: item.component_id }] : []) ?? []}
        isCAD={modelKind === 'cad'} onChangeMap={nextMap => controllerRef.current?.setComponentMap(nextMap)} onRestoreMap={() => controllerRef.current?.restoreConfiguredMap()}
        onSelectNode={path => controllerRef.current?.selectNode(path)} onSelectComponent={id => controllerRef.current?.selectComponent(id)}
        onFocus={() => controllerRef.current?.focusSelection()} onClear={() => controllerRef.current?.clearSelection()} /></div>}
      {bindingSignal !== null && realReport.data && map && modelKind && <BindingDialog sessionId={realReport.data.session_id} map={map} modelKind={modelKind} selection={selection} initialSignalId={bindingSignal} onClose={() => setBindingSignal(null)} onChangeMap={next => controllerRef.current?.setComponentMap(next)} onSaved={revision => {
        setBindingSignal(null); void client.invalidateQueries({ queryKey: ['robot-revisions'] }); recheck.mutate(revision.id);
      }} />}
    </main>}
    </div>
    <AISettings open={showAI} onOpenChange={setShowAI} />
    <Dialog open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}><DialogContent className="navigation-dialog" onCloseAutoFocus={event => { if (showHelp || showSettings || showAI || showOnboarding) event.preventDefault(); else if (navigating.current) { event.preventDefault(); navigating.current = false; document.getElementById('main-content')?.focus({ preventScroll: true }); } }}><DialogHeader><DialogTitle>Your workflow</DialogTitle><DialogDescription>From a robot log to an inspection in VR.</DialogDescription></DialogHeader>{navigation}</DialogContent></Dialog>
    <Dialog open={showSettings} onOpenChange={setShowSettings}><DialogContent className="settings-dialog" onCloseAutoFocus={restoreNavigationFocus}><DialogHeader><DialogTitle>Settings</DialogTitle><DialogDescription>Choose how Debrief looks on this computer.</DialogDescription></DialogHeader>
      <fieldset className="appearance-options"><legend>Appearance</legend>{(['system', 'light', 'dark'] as const).map(choice => <label key={choice}><input type="radio" name="appearance" value={choice} checked={appearance.theme === choice} onChange={() => appearance.choose(choice)} />{choice === 'system' ? <Monitor aria-hidden="true" /> : choice === 'light' ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}{choice === 'system' ? 'Match this computer' : choice === 'light' ? 'Light' : 'Dark'}</label>)}</fieldset>
    </DialogContent></Dialog>
    <OnboardingModal open={showOnboarding} onOpenChange={setShowOnboarding} onTrySample={() => { changeView('logs'); }} />
    <Dialog open={showHelp} onOpenChange={setShowHelp}><DialogContent className="settings-dialog" onCloseAutoFocus={restoreNavigationFocus}><DialogHeader><DialogTitle>Getting started</DialogTitle><DialogDescription>Open a log, review possible issues, and see where to look.</DialogDescription></DialogHeader>
      <div className="help-content"><h3>Open a log</h3><p>Choose the .dsevents file from the Driver Station, or a .wpilog from WPILib or AdvantageKit. The file can be up to 100 MB. You can also try the labeled sample without setup.</p>
        <h3>Review possible issues</h3><p>For your own log, connect AI once using your ChatGPT / Codex plan, an API key, or Ollama on this computer. Debrief chooses a model and starts the review. Each issue explains what the log shows and what to check. Next moves to another issue.</p>
        <h3>See where to look</h3><p>Include your original .glb or .gltf robot model with the log, or add it later. For a .gltf with separate files, choose the whole export folder. You only need to add the model once. Show on robot focuses the suggested part; on a phone, Back to finding returns to the explanation.</p>
        <p>AI suggests locations from the log and part names. Check the physical robot to verify them. Evidence, saved notes, and more view tools are optional and stay available below each result.</p></div>
    </DialogContent></Dialog>
  </div></AISetupContext.Provider>;
}
