import { FlaskConical } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { useIntake, type IntakeControls } from '../hooks/useIntake';
import { fromList, CAD_ACCEPT } from '../lib/intake';
import { CadMapPanel } from './CadMapPanel';
import { CadStatus } from './ReviewSetup';
import { ErrorNotice } from './ErrorNotice';
import { Button } from './ui/button';

/** The two hidden pickers behind Add CAD and Choose CAD folder. */
export function CadInputs({ intake }: { intake: IntakeControls }) {
  return <>
    <input ref={intake.files} className="sr-only" tabIndex={-1} type="file" multiple accept={CAD_ACCEPT} aria-label="Choose robot log or CAD files"
      onChange={event => { intake.acceptCAD(fromList(event.target.files ?? [])); event.target.value = ''; }} />
    <input ref={intake.folder} className="sr-only" tabIndex={-1} type="file" multiple {...{ webkitdirectory: '', directory: '' }} aria-label="Choose robot CAD export folder"
      onChange={event => { intake.acceptCAD(fromList(event.target.files ?? [])); event.target.value = ''; }} />
    {intake.problem && <ErrorNotice error={intake.problem} title="Choose a different file" />}
  </>;
}

/** The robot's own 3D model: added once, kept for every log, and changed here. */
export function RobotPanel() {
  const [, setParameters] = useSearchParams();
  const intake = useIntake(() => undefined);
  return <div className="flex flex-col gap-8">
    <CadInputs intake={intake} />
    <div className="flex flex-col gap-4">
      <CadStatus intake={intake} />
      {intake.asset && <CadMapPanel assetId={intake.asset.id} />}
    </div>
    <section aria-labelledby="practice-title" className="flex flex-col gap-3 border-t border-border pt-6">
      <h3 id="practice-title" className="text-base font-semibold">Practice mode</h3>
      <p className="max-w-[62ch] text-sm text-muted-foreground">Click around your robot and try made-up problems, to see how Debrief points to a part. Nothing here comes from your logs.</p>
      <div><Button variant="outline" onClick={() => setParameters(previous => { const next = new URLSearchParams(previous); next.set('view', 'robot'); for (const key of ['section', 'log', 'report', 'finding']) next.delete(key); return next; })}><FlaskConical data-icon="inline-start" />Open practice mode</Button></div>
    </section>
  </div>;
}
