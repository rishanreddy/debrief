import { Check, CircleHelp, Lock, Settings2 } from 'lucide-react';
import { Button } from './ui/button';

export interface WorkflowStep { number: number; title: string; hint: string; locked: boolean; done: boolean; open: () => void }
export type StepState = 'current' | 'locked' | 'done' | 'upcoming';

/**
 * The whole menu: the three steps, then Settings and Help. Everything that is set up once lives in
 * Settings, so nothing else competes with the steps.
 */
export function AppNav({ steps, stage, page, aiReady, robotReady, onSettings, onHelp }: {
  steps: WorkflowStep[]; stage: number | null; page: 'settings' | 'help' | null;
  aiReady: boolean; robotReady: boolean | null; onSettings: () => void; onHelp: () => void;
}) {
  return <>
    <nav className="workspace-nav" aria-label="Workspace">
      <ol className="workflow-path">{steps.map(step => {
        const state: StepState = stage === step.number ? 'current' : step.locked ? 'locked' : step.done ? 'done' : 'upcoming';
        return <li key={step.number} data-state={state}>
          <button type="button" aria-current={state === 'current' ? 'step' : undefined} disabled={step.locked && state !== 'current'} onClick={step.open}>
            <span className="workflow-number" aria-hidden="true">{state === 'done' ? <Check /> : state === 'locked' ? <Lock /> : step.number}</span>
            <span>{step.title}<small>{step.hint}</small></span>
          </button>
        </li>;
      })}</ol>
    </nav>
    <div className="sidebar-foot">
      <Button variant="ghost" aria-current={page === 'settings' ? 'page' : undefined} onClick={onSettings}><Settings2 data-icon="inline-start" />Settings</Button>
      <Button variant="ghost" aria-current={page === 'help' ? 'page' : undefined} onClick={onHelp}><CircleHelp data-icon="inline-start" />Help</Button>
      {(!aiReady || robotReady === false) && <dl className="sidebar-status" aria-label="Still to set up">
        <div><dt>AI</dt><dd data-state={aiReady ? 'done' : 'todo'}>{aiReady ? 'Connected' : 'Not set up'}</dd></div>
        {robotReady !== null && <div><dt>Robot</dt><dd data-state={robotReady ? 'done' : 'todo'}>{robotReady ? 'Added' : 'Not added'}</dd></div>}
      </dl>}
    </div>
  </>;
}
