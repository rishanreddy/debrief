import { Box, Check, FolderOpen, LoaderCircle, Upload } from 'lucide-react';
import type { IntakeControls } from '../hooks/useIntake';
import { useAIActions, useAISetup } from '../hooks/useAI';
import type { AIDefault, CadInventory } from '../types/analysis';
import { Button } from './ui/button';
import { ErrorNotice } from './ErrorNotice';

export const SHARING = 'Your connected AI receives log readings, robot part names, and your robot description. Your original files stay on this computer.';

/**
 * The original robot CAD in use. It is optional and is kept for every later log. A screen that already
 * asks for the model in its own words passes `explain={false}`, and adding it becomes the main action.
 */
export function CadStatus({ intake, explain = true }: { intake: IntakeControls; explain?: boolean }) {
  const { asset, model, cad } = intake;
  const idle = !cad.isPending;
  return <div className="cad-status">
    {(explain || cad.isPending || asset || model.isPending) && <p className="setup-line" data-state={cad.isPending ? 'uploading' : asset ? 'saved' : 'empty'} role={cad.isPending ? 'status' : undefined}>{cad.isPending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : asset ? <Check aria-hidden="true" /> : <Box aria-hidden="true" />}
      <span>{cad.isPending ? 'Saving your model and checking its resources...' : asset ? asset.name : model.isPending ? 'Looking for your saved model...'
        : 'Add your 3D robot model to see where to look. This is optional and only needed once.'}</span></p>}
    {asset?.inventory && !cad.isPending && <CadInventoryLine inventory={asset.inventory} />}
    <div className="log-actions">
      <Button variant={explain || asset ? 'outline' : 'default'} size="sm" disabled={!idle} onClick={() => intake.files.current?.click()}><Upload data-icon="inline-start" />{asset ? 'Replace CAD' : 'Add CAD'}</Button>
      <Button variant="ghost" size="sm" disabled={!idle} onClick={() => intake.folder.current?.click()}><FolderOpen data-icon="inline-start" />Choose CAD folder</Button>
    </div>
    {explain && <p className="log-hint">Use your original .glb or .gltf. For a .gltf with separate files, choose its whole export folder.</p>}
    {cad.error && <ErrorNotice error={cad.error} title="Your CAD could not be saved" />}
    {model.error && <ErrorNotice error={model.error} title="Saved CAD could not be loaded" onRetry={() => { void model.refetch(); }} />}
  </div>;
}

/** CAD labels suggest an inventory; they cannot prove that an unlabeled part is absent. */
function CadInventoryLine({ inventory }: { inventory: CadInventory }) {
  const list = (items: string[]) => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
  return <p className="log-hint cad-inventory">
    {inventory.found.length > 0 && <>Recognized in CAD labels: {list(inventory.found)}. </>}
    {inventory.missing.length > 0 && <>Not recognized: {list(inventory.missing)}. These parts may be absent or have unfamiliar names. Findings without a matching part remain listed.</>}
  </p>;
}

/** The single thing still needed before AI can review logs by itself. */
export function AIConnectPrompt({ ai, onRetry }: { ai: AIDefault; onRetry?: () => void }) {
  const setup = useAISetup();
  const actions = useAIActions();
  const failure = actions.signIn.error ?? actions.allow.error ?? actions.local.error;
  const name = ai.connection?.name ?? 'This AI';
  let content;
  switch (ai.state) {
    case 'needs_connection':
      content = <><p>Connect AI to explain possible problems and find the affected parts. Future logs are reviewed automatically.</p>
        <Button onClick={setup.open}>Connect AI</Button></>;
      break;
    case 'needs_permission':
      content = <><p>{name} is connected. Allow it to review your logs?</p>
        <div className="log-actions"><Button disabled={actions.allow.isPending || !ai.connection} onClick={() => { if (ai.connection) actions.allow.mutate(ai.connection.id); }}>Allow AI review</Button></div>
        <p className="log-hint">{SHARING}</p></>;
      break;
    case 'needs_sign_in':
      content = <><p>{ai.message}</p>
        <div className="log-actions"><Button disabled={actions.signIn.isPending} onClick={() => actions.signIn.mutate(ai.connection?.provider === 'chatgpt_plan' ? ai.connection.id : null)}>Sign in again</Button>
          <Button variant="ghost" onClick={setup.open}>AI setup</Button></div></>;
      break;
    case 'unavailable':
      content = <><p role="alert">{ai.message}</p>
        <div className="log-actions">{onRetry && <Button variant="outline" onClick={onRetry}>Try again</Button>}<Button variant="ghost" onClick={setup.open}>AI setup</Button></div></>;
      break;
    case 'ready':
      return null;
  }
  return <div className="ai-prompt" data-state={ai.state}>{content}{failure && <ErrorNotice error={failure} />}</div>;
}
