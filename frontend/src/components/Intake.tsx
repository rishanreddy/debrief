import { LoaderCircle } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import type { IntakeControls } from '../hooks/useIntake';
import { useAIDefault } from '../hooks/useAI';
import { ErrorNotice } from './ErrorNotice';
import { FolderOpen } from 'lucide-react';
import { Button } from './ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from './ui/empty';

/** First screen: drop the log, and Debrief does the rest. AI and the robot model are set up once, in Settings. */
export function Intake({ intake, dragging, secondary = false }: { intake: IntakeControls; dragging: boolean; /** Something above already is the main action. */ secondary?: boolean }) {
  const ai = useAIDefault();
  const [, setParameters] = useSearchParams();
  function openSettings(section: 'ai' | 'robot') { setParameters(previous => { const next = new URLSearchParams(previous); next.set('view', 'settings'); next.set('section', section); return next; }); }
  const ready = ai.data?.state === 'ready';
  return <div className="intake">
    <section className="log-welcome" aria-label="Open a robot log" data-dragging={dragging}>
      <Empty><EmptyHeader><EmptyTitle><h2>Drop your robot log here</h2></EmptyTitle>
        <EmptyDescription>{dragging ? 'Drop your files here to open them.' : intake.asset
          ? `A Driver Station .dsevents file or a WPILOG, up to 100\u00a0MB. Findings are shown on ${intake.asset.name}.`
          : 'A Driver Station .dsevents file or a WPILOG, up to 100\u00a0MB.'}</EmptyDescription></EmptyHeader>
        <EmptyContent><div className="log-actions"><Button size="lg" variant={secondary ? 'outline' : 'default'} disabled={intake.busy} onClick={() => intake.files.current?.click()}><FolderOpen data-icon="inline-start" />Choose a log</Button>
          <Button size="lg" variant="outline" disabled={intake.busy} onClick={intake.sample}>Try a sample log</Button></div></EmptyContent></Empty>
    </section>
    {ai.error ? <ErrorNotice error={ai.error} title="AI settings could not be loaded" onRetry={() => { void ai.refetch(); }} />
      : ready ? <p className="intake-reassurance">AI is ready. New logs are reviewed automatically.{!intake.asset && !intake.model.isPending && <> No robot model yet. <Button variant="link" className="h-auto p-0" onClick={() => openSettings('robot')}>Add your robot</Button> to see each problem on it.</>}</p>
      : ai.data?.state === 'unavailable' ? <div className="intake-needs" role="alert"><p>{ai.data.message}</p>
        <div className="log-actions"><Button variant="outline" onClick={() => { void ai.refetch(); }}>Try again</Button><Button variant="ghost" onClick={() => openSettings('ai')}>AI settings</Button></div></div>
      : ai.data?.state === 'needs_connection' ? <p className="intake-reassurance">Basic checks run on this computer. For more detailed explanations, <Button variant="link" className="h-auto p-0" onClick={() => openSettings('ai')}>connect AI in Settings</Button>.</p>
      : ai.data && <p className="intake-reassurance">{ai.data.message} <Button variant="link" className="h-auto p-0" onClick={() => openSettings('ai')}>Open AI settings</Button></p>}
    {intake.cad.isPending && <p className="setup-line" role="status"><LoaderCircle className="animate-spin" aria-hidden="true" />Saving your robot model...</p>}
    {intake.cad.error && <ErrorNotice error={intake.cad.error} title="Your CAD could not be saved" />}
    {intake.model.error && <ErrorNotice error={intake.model.error} title="Saved CAD could not be loaded" onRetry={() => { void intake.model.refetch(); }} />}
  </div>;
}
