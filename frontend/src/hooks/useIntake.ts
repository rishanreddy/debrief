import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { logsApi } from '../services/logs';
import { modelAssets } from '../services/modelAssets';
import { collectDropped, sortIntake, sortCadIntake, type IncomingFile, type Intake, type IncomingLog } from '../lib/intake';

function asError(error: unknown, fallback: string): Error {
  return error instanceof Error ? error : new Error(fallback);
}

/** One place that turns dropped or chosen files into a saved log and, if present, saved CAD. */
export function useIntake(onSaved: (logId: string) => void) {
  const client = useQueryClient();
  const files = useRef<HTMLInputElement | null>(null);
  const folder = useRef<HTMLInputElement | null>(null);
  const [problem, setProblem] = useState<Error | null>(null);
  const model = useQuery({ queryKey: ['model-choice'], queryFn: ({ signal }) => modelAssets.current(signal) });
  const cad = useMutation({ mutationKey: ['upload-cad'], mutationFn: (items: IncomingFile[]) => modelAssets.upload(items), onSuccess: asset => {
    client.setQueryData(['model-choice'], { asset });
    client.setQueryData(['model-asset', asset.id], asset);
    void client.invalidateQueries({ queryKey: ['robot-model'] });
  } });
  const log = useMutation({ mutationFn: (selection: IncomingLog | { kind: 'station'; name: string } | 'sample') => selection === 'sample' ? logsApi.sample()
    : selection.kind === 'station' ? logsApi.openStation(selection.name)
    : selection.kind === 'wpilog' ? logsApi.upload(selection.entry.file) : logsApi.uploadDriverStation(selection.entry.file), onSuccess: source => {
    client.setQueryData(['saved-log', source.id], source);
    void client.invalidateQueries({ queryKey: ['saved-logs'] });
    void client.invalidateQueries({ queryKey: ['station-logs'] });
    onSaved(source.id);
  } });
  /** Start saving everything in a selection. The CAD and the log upload together. */
  function accept(items: IncomingFile[]) {
    setProblem(null); log.reset(); cad.reset();
    let sorted: Intake;
    try { sorted = sortIntake(items); }
    catch (error) { setProblem(asError(error, 'Choose a different file.')); return; }
    if (sorted.cad.length) cad.mutate(sorted.cad);
    if (sorted.log) log.mutate(sorted.log);
  }
  function drop(transfer: DataTransfer) {
    collectDropped(transfer).then(accept, (error: unknown) => setProblem(asError(error, 'The dropped files could not be read.')));
  }
  function sample() { setProblem(null); log.reset(); log.mutate('sample'); }
  /** Open a log straight from this computer's Driver Station folder. */
  function openStation(name: string) { setProblem(null); log.reset(); log.mutate({ kind: 'station', name }); }
  function acceptCAD(items: IncomingFile[]) {
    setProblem(null); cad.reset();
    try { cad.mutate(sortCadIntake(items)); }
    catch (error) { setProblem(asError(error, 'Choose your robot CAD.')); }
  }
  function dropCAD(transfer: DataTransfer) {
    collectDropped(transfer).then(acceptCAD, (error: unknown) => setProblem(asError(error, 'The CAD folder could not be read.')));
  }
  return { files, folder, problem, model, asset: model.data?.asset ?? null, cad, log, accept, drop, acceptCAD, dropCAD, sample, openStation,
    busy: cad.isPending || log.isPending };
}
export type IntakeControls = ReturnType<typeof useIntake>;
