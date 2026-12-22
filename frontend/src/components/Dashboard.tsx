import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { Menu } from 'lucide-react';
import { AISetupContext, useAIDefault } from '../hooks/useAI';
import { useWorkflow } from '../hooks/useWorkflow';
import { setupApi } from '../services/setup';
import { AppNav, type WorkflowStep } from './AppNav';
import { BootScreen } from './BootScreen';
import { BrandMark } from './BrandMark';
import { ErrorBoundary } from './ErrorBoundary';
import { ErrorNotice } from './ErrorNotice';
import { HeadsetHome } from './HeadsetHome';
import { LogWorkspace } from './LogWorkspace';
import { PracticeMode } from './PracticeMode';
import { SettingsPage } from './SettingsPage';
import { SetupWizard } from './SetupWizard';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';

const TITLES = { logs: 'Robot logs', robot: 'Practice mode', settings: 'Settings', vr: 'Headset workspace' } as const;

function Brand() {
  return <div className="brand"><div className="brand-symbol"><BrandMark /></div>
    <div><span>Debrief</span></div></div>;
}

export function Dashboard() {
  const [parameters, setParameters] = useSearchParams();
  const setup = useQuery({ queryKey: ['first-run-setup'], queryFn: ({ signal }) => setupApi.status(signal) });
  const settingUp = setup.data?.state === 'setup';
  const ai = useAIDefault();
  const workflow = useWorkflow();
  const requestedView = parameters.get('view');
  // Existing saved-log, setup, and OAuth links still open their computer workflow directly. Practice
  // mode never shows a saved report, so a link that asks for one opens it on its log's page.
  const view = requestedView === 'robot' && !parameters.has('report') ? 'robot'
    : requestedView === 'vr' ? 'vr' : requestedView === 'settings' ? 'settings' : 'logs';
  const workspaceRoute = `${view}:${parameters.get('log') ?? ''}`;
  const previousWorkspaceRoute = useRef(workspaceRoute);
  useEffect(() => {
    document.title = `${TITLES[view]} | Debrief`;
    if (previousWorkspaceRoute.current !== workspaceRoute) {
      document.getElementById('main-content')?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
    previousWorkspaceRoute.current = workspaceRoute;
  }, [view, workspaceRoute]);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  // Everything about AI is set up in Settings, so any place that needs it sends the person there.
  const setParametersRef = useRef(setParameters);
  setParametersRef.current = setParameters;
  const aiSetup = useMemo(() => ({ open: () => setParametersRef.current(previous => { const next = new URLSearchParams(previous); next.set('view', 'settings'); next.set('section', 'ai'); return next; }) }), []);
  useEffect(() => {
    // Returning from a sign-in on another site: the new connection is chosen on the server, so drop its markers.
    const returning = parameters.get('ai') === 'settings' || parameters.get('ai') === 'connected' || parameters.has('connection');
    if (!returning || setup.isPending) return;
    setParameters(previous => {
      const next = new URLSearchParams(previous);
      if (!settingUp) { next.set('view', 'settings'); next.set('section', 'ai'); }
      next.delete('ai'); next.delete('connection');
      return next;
    }, { replace: true });
  }, [parameters, setParameters, setup.isPending, settingUp]);
  // Finishing setup lands on the first page of the app, which should be the thing a keyboard or screen reader meets.
  const wasSettingUp = useRef(false);
  useEffect(() => {
    if (wasSettingUp.current && !settingUp) window.setTimeout(() => document.getElementById('main-content')?.focus({ preventScroll: true }), 0);
    wasSettingUp.current = settingUp;
  }, [settingUp]);
  const navigating = useRef(false);
  function changeView(next: 'vr' | 'logs') {
    navigating.current = mobileMenuOpen;
    setParameters(previous => { const value = new URLSearchParams(previous); value.set('view', next); value.delete('section'); return value; });
    setMobileMenuOpen(false);
  }
  function openSettings(section: 'appearance' | 'help') {
    navigating.current = mobileMenuOpen;
    setParameters(previous => { const value = new URLSearchParams(previous); value.set('view', 'settings'); value.set('section', section); return value; });
    setMobileMenuOpen(false);
  }
  const hasLog = z.uuid().safeParse(parameters.get('log')).success;
  // Practice mode is a side tool, not one of the three steps.
  const stage = view === 'vr' ? 3 : view === 'logs' ? (hasLog ? 2 : 1) : null;
  const canFind = hasLog || Boolean(workflow.latest);
  const vrLocked = workflow.pending || workflow.vrNeeds !== null;
  function findOnRobot() {
    // The log that is already open stays; otherwise the most recently checked one opens.
    const latest = workflow.latest;
    if (hasLog || !latest) { changeView('logs'); return; }
    setParameters({ view: 'logs', log: latest.session_id, report: latest.id });
    setMobileMenuOpen(false);
  }
  const steps: WorkflowStep[] = [
    { number: 1, title: 'Check a log', hint: 'Upload and read the recorded events', locked: false, done: Boolean(workflow.latest),
      open: () => { setParameters({ view: 'logs' }); setMobileMenuOpen(false); } },
    { number: 2, title: 'Find it on the robot', hint: canFind || workflow.pending ? 'Review findings beside your CAD' : 'Check a log first',
      locked: !canFind, done: stage === 3 && canFind, open: findOnRobot },
    { number: 3, title: 'Review in VR', hint: workflow.vrNeeds && !workflow.pending ? workflow.vrNeeds : 'Pair a headset and open a report',
      locked: vrLocked, done: false, open: () => changeView('vr') },
  ];
  const navigation = <AppNav steps={steps} stage={stage} aiReady={ai.data?.state === 'ready'} robotReady={workflow.pending ? null : workflow.hasModel}
    page={view === 'settings' ? parameters.get('section') === 'help' ? 'help' : 'settings' : null}
    onSettings={() => openSettings('appearance')} onHelp={() => openSettings('help')} />;
  // A new computer sees one guided screen and nothing else, so there is nothing to get lost in.
  if ((setup.isPending || setup.isError) && !setup.data) {
    return <div className="setup-shell">{setup.isError
      ? <main id="main-content" tabIndex={-1} className="setup-page"><ErrorNotice error={setup.error} title="Setup could not be loaded" onRetry={() => { void setup.refetch(); }} /></main>
      : <main id="main-content" tabIndex={-1}><BootScreen /></main>}</div>;
  }
  if (setup.data && settingUp) return <AISetupContext.Provider value={aiSetup}><div className="setup-shell"><a className="skip-link" href="#main-content">Skip to main content</a>
    <SetupWizard state={setup.data} /></div></AISetupContext.Provider>;
  return <AISetupContext.Provider value={aiSetup}><div className="app-shell"><a className="skip-link" href="#main-content">Skip to main content</a>
    <header className="app-sidebar">
      <button type="button" className="brand-home" onClick={() => setParameters({})}><Brand /><span className="sr-only"> home</span></button>
      <Button className="mobile-menu" variant="outline" onClick={() => setMobileMenuOpen(true)}><Menu data-icon="inline-start" />Menu</Button>
      <div className="sidebar-content">{navigation}</div>
    </header>
    <div className="app-main">
      <ErrorBoundary key={view}>
        {view === 'settings' ? <SettingsPage /> : view === 'vr' ? <HeadsetHome needs={workflow.vrNeeds} pending={workflow.pending} />
          : view === 'robot' ? <PracticeMode /> : <LogWorkspace />}
      </ErrorBoundary>
    </div>
    <Dialog open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}><DialogContent className="navigation-dialog" onCloseAutoFocus={event => { if (navigating.current) { event.preventDefault(); navigating.current = false; document.getElementById('main-content')?.focus({ preventScroll: true }); } }}><DialogHeader><DialogTitle>Your workflow</DialogTitle><DialogDescription>From a robot log to an inspection in VR.</DialogDescription></DialogHeader>{navigation}</DialogContent></Dialog>
  </div></AISetupContext.Provider>;
}
