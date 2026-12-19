import { useEffect, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, LoaderCircle } from 'lucide-react';
import { z } from 'zod';
import { useAIDefault } from '../hooks/useAI';
import { useFileDrop } from '../hooks/useFileDrop';
import { useIntake } from '../hooks/useIntake';
import { setupApi, setupStateSchema } from '../services/setup';
import { BrandMark } from './BrandMark';
import { ErrorNotice } from './ErrorNotice';
import { CadStatus } from './ReviewSetup';
import { CadInputs } from './RobotPanel';
import { AIPanel } from './AIPanel';
import { Button } from './ui/button';
import { Stepper } from './ui/stepper';

const STEPS = [{ id: 'ai', label: 'Connect AI' }, { id: 'robot', label: 'Add your robot' }] as const;

/**
 * The first screen on a new computer. Two things only a person can give: permission to use an AI,
 * and the robot's 3D model. Nothing else is shown, so nothing else can be confusing.
 */
export function SetupWizard({ state }: { state: z.infer<typeof setupStateSchema> }) {
  const client = useQueryClient();
  const ai = useAIDefault();
  const intake = useIntake(() => undefined);
  const drop = useFileDrop({ disabled: intake.busy, onDrop: intake.dropCAD });
  const heading = useRef<HTMLHeadingElement>(null);
  // The former ready step resumes at the robot, where setup now finishes directly.
  const step = state.state === 'setup' && state.step !== 'ai' ? 'robot' : 'ai';
  const aiReady = ai.data?.state === 'ready';
  const robotReady = Boolean(intake.asset) && !intake.cad.isPending && !intake.model.isPending;
  const save = useMutation({ mutationFn: setupApi.update, onSuccess: result => {
    client.setQueryData(['first-run-setup'], result);
  }, onError: () => { void ai.refetch(); void intake.model.refetch(); } });
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [step]);
  const aiStatus = ai.isPending ? <p className="setup-line" role="status"><LoaderCircle className="animate-spin" aria-hidden="true" />Checking your connection...</p>
    : ai.error ? <ErrorNotice error={ai.error} title="AI could not be checked" onRetry={() => { void ai.refetch(); }} />
    : ai.data.state === 'ready' ? <p className="setup-line"><Check aria-hidden="true" />{ai.data.connection?.name} is ready.</p>
    : <AIPanel />;
  return <main id="main-content" tabIndex={-1} className="setup-page" data-dragging={drop.dragging} {...drop.handlers}>
    <CadInputs intake={intake} />
    <section className="setup-card" aria-label="Set up Debrief">
      <header className="setup-intro">
        <span className="setup-mark" aria-hidden="true"><BrandMark /></span>
        <h1>Set up Debrief</h1>
        <p>Two quick steps, once. After that, just choose a log.</p>
      </header>
      <Stepper steps={STEPS} current={step} label="Setup progress" />
      <div className="setup-stage" aria-busy={save.isPending}>
        <h2 ref={heading} tabIndex={-1}>{step === 'ai' ? 'Connect an AI' : 'Add your robot’s original CAD'}</h2>
        {step === 'ai' ? <>
          <p>AI explains each problem in plain words and finds the part on your robot. It is the one thing Debrief cannot do without.</p>
          {aiStatus}
          {aiReady && <Button disabled={save.isPending} onClick={() => save.mutate('robot')}>Continue to robot<ArrowRight data-icon="inline-end" /></Button>}
        </> : <>
          <p>Choose the .glb file from your CAD, or the whole export folder for a .gltf. Debrief keeps your model exactly as it is.</p>
          <CadStatus intake={intake} />
          <p className="setup-autonomy">No component tagging is required. You can see how Debrief reads your model any time in Settings.</p>
          {!aiReady && aiStatus}
          <div className="log-actions"><Button variant="ghost" disabled={save.isPending || intake.cad.isPending} onClick={() => save.mutate('ai')}><ArrowLeft data-icon="inline-start" />Back</Button>
            <Button disabled={!robotReady || !aiReady || save.isPending} onClick={() => save.mutate('finish')}>{save.isPending ? 'Saving setup...' : 'Start reviewing logs'}<ArrowRight data-icon="inline-end" /></Button></div>
        </>}
        {save.error && <ErrorNotice error={save.error} title="Setup could not be saved" />}
      </div>
      <footer className="setup-footer"><p>Your progress is saved on this computer.</p><Button variant="ghost" disabled={save.isPending || intake.cad.isPending} onClick={() => save.mutate('skip')}>Set up later</Button></footer>
    </section>
  </main>;
}
