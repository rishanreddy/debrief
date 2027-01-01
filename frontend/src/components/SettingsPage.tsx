import type { ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { ArrowLeft, Bot, Box, CircleHelp, Palette, type LucideIcon } from 'lucide-react';
import { useAIDefault } from '../hooks/useAI';
import { useTheme } from '../hooks/useTheme';
import { useWorkflow } from '../hooks/useWorkflow';
import { AIPanel } from './AIPanel';
import { RobotPanel } from './RobotPanel';
import { Button } from './ui/button';
import { Label } from './ui/label';
import { Switch } from './ui/switch';

export const SETTINGS_SECTIONS = ['appearance', 'ai', 'robot', 'help'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
const sectionSchema = z.enum(SETTINGS_SECTIONS);

const SECTIONS: { id: SettingsSection; label: string; title: string; text: string; icon: LucideIcon }[] = [
  { id: 'appearance', label: 'Appearance', title: 'Appearance', text: 'How Debrief looks on this computer.', icon: Palette },
  { id: 'ai', label: 'AI', title: 'AI review', text: 'The AI that explains each problem in your logs and finds the part on your robot.', icon: Bot },
  { id: 'robot', label: 'Robot', title: 'Your robot', text: 'Your robot’s 3D model. Add it once and every log uses it.', icon: Box },
  { id: 'help', label: 'Help', title: 'Help', text: 'How Debrief works, in three steps.', icon: CircleHelp },
];

function AppearancePanel() {
  const appearance = useTheme();
  return <div className="flex flex-col gap-4">
    <div className="flex items-center justify-between gap-6 rounded-xl border border-border bg-card p-4">
      <div className="min-w-0"><Label htmlFor="dark-mode" className="text-[0.9375rem] font-semibold">Dark mode</Label>
        <p id="dark-mode-help" className="mt-1 text-sm text-muted-foreground">Easier on the eyes in a dim pit.</p></div>
      <Switch id="dark-mode" aria-describedby="dark-mode-help" checked={appearance.dark} onCheckedChange={on => appearance.choose(on ? 'dark' : 'light')} />
    </div>
    {appearance.theme !== 'system' && <div><Button variant="ghost" size="sm" className="-ml-2" onClick={() => appearance.choose('system')}>Match my computer instead</Button></div>}
  </div>;
}

function HelpPanel() {
  const steps = [
    ['Check a log', 'On the Driver Station computer, new match logs are listed for you. Anywhere else, choose the .dsevents file, or a .wpilog from WPILib or AdvantageKit. Debrief lists each possible problem and what the log recorded.'],
    ['Find it on the robot', 'Each problem is shown on your robot’s own 3D model, with what to check. The part is suggested from the log, so confirm it on the real robot.'],
    ['Review in VR', 'Pair a Meta Quest headset to walk around the robot with your team and read the same findings.'],
  ] as const;
  return <div className="flex flex-col gap-6">
    <ol className="flex flex-col gap-4">{steps.map(([title, text], index) => <li key={title} className="flex items-start gap-3">
      <span aria-hidden="true" className="grid size-7 flex-none place-items-center rounded-full border border-border-strong text-[0.8125rem] font-semibold">{index + 1}</span>
      <div><h3 className="text-[0.9375rem] font-semibold">{title}</h3><p className="mt-1 max-w-[62ch] text-sm text-muted-foreground">{text}</p></div></li>)}</ol>
    <p className="max-w-[62ch] text-sm text-muted-foreground">Your files stay on this computer. Only the readings, part names, and robot description from a log you open are shared with the AI you connect.</p>
  </div>;
}

/** Everything that is set up once lives here. Each section is one screen of its own. */
export function SettingsPage() {
  const [parameters, setParameters] = useSearchParams();
  const parsed = sectionSchema.safeParse(parameters.get('section'));
  const section = parsed.success ? parsed.data : 'appearance';
  const ai = useAIDefault();
  const workflow = useWorkflow();
  const current = SECTIONS.find(item => item.id === section) ?? SECTIONS[0]!;
  const hasLog = z.uuid().safeParse(parameters.get('log')).success;
  const status: Partial<Record<SettingsSection, string>> = {
    ai: ai.data?.state === 'ready' ? 'Connected' : ai.isPending ? undefined : 'Not set up',
    robot: workflow.pending ? undefined : workflow.hasModel ? 'Added' : 'Not added',
  };
  function choose(next: SettingsSection) { setParameters(previous => { const value = new URLSearchParams(previous); value.set('view', 'settings'); value.set('section', next); value.delete('ai_status'); return value; }, { replace: true }); }
  function back() { setParameters(previous => { const value = new URLSearchParams(previous); value.set('view', 'logs'); value.delete('section'); value.delete('ai_status'); return value; }); }
  const panel: Record<SettingsSection, ReactNode> = {
    appearance: <AppearancePanel />,
    ai: <AIPanel onDone={hasLog ? back : undefined} />,
    robot: <RobotPanel />,
    help: <HelpPanel />,
  };
  return <main id="main-content" tabIndex={-1} className="workspace settings-page">
    <header className="workspace-title">
      {hasLog && <Button variant="ghost" className="-ml-3 self-start" onClick={back}><ArrowLeft data-icon="inline-start" />Back to your log</Button>}
      <h1>Settings</h1>
      <p>Set these up once. Change them any time.</p>
    </header>
    <div className="settings-layout">
      <nav aria-label="Settings sections" className="settings-nav">
        <ul>{SECTIONS.map(item => <li key={item.id}>
          <button type="button" aria-current={item.id === section ? 'page' : undefined} onClick={() => choose(item.id)}>
            <item.icon aria-hidden="true" /><span>{item.label}</span>
            {status[item.id] && <small data-state={status[item.id] === 'Not set up' || status[item.id] === 'Not added' ? 'todo' : 'done'}>{status[item.id]}</small>}
          </button></li>)}</ul>
      </nav>
      <section aria-labelledby="settings-section-title" className="settings-panel">
        <h2 id="settings-section-title">{current.title}</h2>
        <p className="settings-panel-text">{current.text}</p>
        {panel[section]}
      </section>
    </div>
  </main>;
}
