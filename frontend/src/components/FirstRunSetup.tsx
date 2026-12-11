import { useEffect, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, LoaderCircle } from 'lucide-react';
import { z } from 'zod';
import { useAIDefault, useAISetup } from '../hooks/useAI';
import type { IntakeControls } from '../hooks/useIntake';
import { setupApi, setupStateSchema } from '../services/setup';
import { Button } from './ui/button';
import { ErrorNotice } from './ErrorNotice';
import { AIConnectPrompt, CadStatus } from './ReviewSetup';
import { AIConnect } from './ai/AIConnect';
import { CadMapPanel } from './CadMapPanel';

export function FirstRunSetup({ state, intake, onDone }: { state: z.infer<typeof setupStateSchema>; intake: IntakeControls; onDone: () => void }) {
  const client = useQueryClient();
  const ai = useAIDefault();
  const connection = useAISetup();
  const heading = useRef<HTMLHeadingElement>(null);
  // The former ready step resumes at the robot, where setup now finishes directly.
  const step = state.state === 'setup' && state.step !== 'ai' ? 'robot' : 'ai';
  const position = step === 'ai' ? 0 : 1;
  const aiReady = ai.data?.state === 'ready';
  const robotReady = Boolean(intake.asset) && !intake.cad.isPending && !intake.model.isPending;
  const save = useMutation({ mutationFn: setupApi.update, onSuccess: result => {
    client.setQueryData(['first-run-setup'], result);
    if (result.state === 'complete') onDone();
  }, onError: () => { void ai.refetch(); void intake.model.refetch(); } });
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [step]);
  const aiStatus = ai.isPending ? <p className="setup-line" role="status"><LoaderCircle className="animate-spin" aria-hidden="true" />Checking your connection...</p>
    : ai.error ? <ErrorNotice error={ai.error} title="AI could not be checked" onRetry={() => { void ai.refetch(); }} />
    : ai.data.state === 'ready' ? <div className="setup-confirmation"><p className="setup-line"><Check aria-hidden="true" />{ai.data.connection?.name} is ready.</p><Button variant="ghost" onClick={connection.open}>Change AI</Button></div>
    : ai.data.state === 'needs_connection' ? <AIConnect intro={false} />
    : <AIConnectPrompt ai={ai.data} onRetry={() => { void ai.refetch(); }} />;
  return <section className="first-run-setup" aria-label="Set up Debrief">
    <header className="setup-intro"><h1>Set up Debrief</h1><p>Connect AI and add your robot once. After that, just upload a log.</p></header>
    <ol className="setup-steps" aria-label="Setup progress">{['Connect AI', 'Add robot'].map((name, index) => <li key={name} aria-current={index === position ? 'step' : undefined} data-complete={index < position}>
      <span aria-hidden="true">{index < position ? <Check size={16} /> : index + 1}</span>{name}</li>)}</ol>
    <div className="setup-stage" aria-busy={save.isPending}>
      <h2 ref={heading} tabIndex={-1}>{step === 'ai' ? 'Choose the AI that will review your logs' : 'Add your robot’s original CAD'}</h2>
      {step === 'ai' ? <>
        <p>AI explains each problem in plain words and finds the part on your robot. Pick whichever AI you already have.</p>
        {aiStatus}
        {aiReady && <Button disabled={save.isPending} onClick={() => save.mutate('robot')}>Continue to robot<ArrowRight data-icon="inline-end" /></Button>}
      </> : <>
        <p>Upload a .glb file or the whole export folder for a .gltf. Your original model stays unchanged.</p>
        <CadStatus intake={intake} />
        {intake.asset && <CadMapPanel assetId={intake.asset.id} />}
        <p className="setup-autonomy">No component tagging is required. Answering Debrief’s questions helps it show each issue on the right part.</p>
        {!aiReady && aiStatus}
        <div className="log-actions"><Button variant="ghost" disabled={save.isPending || intake.cad.isPending} onClick={() => save.mutate('ai')}><ArrowLeft data-icon="inline-start" />Back</Button>
          <Button disabled={!robotReady || !aiReady || save.isPending} onClick={() => save.mutate('finish')}>{save.isPending ? 'Saving setup...' : 'Start reviewing logs'}<ArrowRight data-icon="inline-end" /></Button></div>
      </>}
      {save.error && <ErrorNotice error={save.error} title="Setup could not be saved" />}
    </div>
    <footer className="setup-footer"><p>Your progress is saved on this computer.</p><Button variant="ghost" disabled={save.isPending || intake.cad.isPending} onClick={() => save.mutate('skip')}>Set up later</Button></footer>
  </section>;
}
