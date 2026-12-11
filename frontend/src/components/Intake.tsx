import { Check, FolderOpen, LoaderCircle, Settings2 } from 'lucide-react';
import type { IntakeControls } from '../hooks/useIntake';
import { useAIDefault, useAISetup } from '../hooks/useAI';
import { AIConnectPrompt, CadStatus } from './ReviewSetup';
import { CadMapPanel } from './CadMapPanel';
import { ErrorNotice } from './ErrorNotice';
import { Button } from './ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from './ui/empty';

/** First screen: drop the log, and Debrief does the rest. CAD and AI are set up once. */
export function Intake({ intake, dragging }: { intake: IntakeControls; dragging: boolean }) {
  const ai = useAIDefault();
  const setup = useAISetup();
  return <div className="intake">
    <section className="log-welcome" aria-label="Open a robot log" data-dragging={dragging}>
      <Empty><EmptyHeader><EmptyTitle><h2>Drop your robot log here</h2></EmptyTitle>
        <EmptyDescription>{dragging ? 'Drop your files here to open them.' : intake.asset
          ? `A Driver Station .dsevents file or a WPILOG, up to 100 MB. Findings are shown on ${intake.asset.name}.`
          : 'A Driver Station .dsevents file or a WPILOG, up to 100 MB. Add your robot’s 3D model with it if you like.'}</EmptyDescription></EmptyHeader>
        <EmptyContent><div className="log-actions"><Button size="lg" disabled={intake.busy} onClick={() => intake.files.current?.click()}><FolderOpen data-icon="inline-start" />Choose a log</Button>
          <Button size="lg" variant="outline" disabled={intake.busy} onClick={intake.sample}>Try a sample log</Button></div></EmptyContent></Empty>
    </section>
    <p className="intake-reassurance">{ai.data?.state === 'ready' ? 'AI is ready. New logs are reviewed automatically.' : 'No setup needed to try the sample. Connect AI when you open your own log.'}</p>
    <details className="intake-settings">
      <summary><span><Settings2 aria-hidden="true" />Robot model and AI settings</span></summary>
    <dl className="setup-status" aria-label="What Debrief will use">
      <div><dt>Robot model</dt><dd><CadStatus intake={intake} />{intake.asset && <CadMapPanel assetId={intake.asset.id} />}</dd></div>
      <div><dt>AI review</dt><dd>
        {ai.isPending ? <p className="setup-line" role="status"><LoaderCircle className="animate-spin" aria-hidden="true" /><span>Checking your AI connection...</span></p>
          : ai.error ? <ErrorNotice error={ai.error} title="AI settings could not be loaded" onRetry={() => { void ai.refetch(); }} />
          : ai.data.state === 'ready' ? <div className="ai-ready"><p className="setup-line"><Check aria-hidden="true" /><span>{ai.data.connection?.name}. Ready to review your logs.</span></p>
            <Button variant="ghost" size="sm" onClick={setup.open}>Change</Button></div>
          : <AIConnectPrompt ai={ai.data} onRetry={() => { void ai.refetch(); }} />}
      </dd></div>
    </dl>
    </details>
    {intake.cad.isPending && <p className="setup-line" role="status"><LoaderCircle className="animate-spin" aria-hidden="true" />Saving your robot model...</p>}
    {intake.cad.error && <ErrorNotice error={intake.cad.error} title="Your CAD could not be saved" />}
    {intake.model.error && <ErrorNotice error={intake.model.error} title="Saved CAD could not be loaded" onRetry={() => { void intake.model.refetch(); }} />}
  </div>;
}
