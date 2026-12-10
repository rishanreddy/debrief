import { useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import type { ComponentMap, ModelKind, SelectedObject } from '../types/viewer';
import type { RobotRevision } from '../types/analysis';
import { analysisApi } from '../services/analysis';
import { logsApi } from '../services/logs';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldSet } from './ui/field';
import { Input } from './ui/input';
import { ErrorNotice } from './LogWorkspace';

const schema = z.object({ signal: z.string().regex(/^[1-9]\d*$/, 'Choose a recorded signal.').refine(value => Number.isSafeInteger(Number(value)), 'Choose a recorded signal.'), component: z.string().min(1, 'Choose the physical part for this reading.'),
  meaning: z.enum(['context', 'connected', 'fault', 'valid', 'brownout', 'voltage']), threshold: z.string(), unit: z.string(),
}).superRefine((value, context) => {
  if (value.meaning !== 'voltage') return;
  if (value.unit.trim() !== 'V') context.addIssue({ code: 'custom', path: ['unit'], message: 'Confirm that this reading uses volts by entering V.' });
  if (!value.threshold.trim() || !Number.isFinite(Number(value.threshold))) context.addIssue({ code: 'custom', path: ['threshold'], message: 'Enter the voltage limit for this check.' });
});

export function BindingDialog({ sessionId, map, modelKind, selection, initialSignalId, onClose, onSaved, onChangeMap, modelAssetId }: {
  sessionId: string; map: ComponentMap; modelKind: ModelKind; selection: SelectedObject | null; initialSignalId: number;
  onClose: () => void; onSaved: (revision: RobotRevision) => void; onChangeMap: (map: ComponentMap) => void;
  modelAssetId?: string | null;
}) {
  const [search, setSearch] = useState('');
  const model = useQuery({ queryKey: ['robot-model', modelAssetId ?? null], queryFn: ({ signal }) => analysisApi.model(signal, modelAssetId) });
  const revisions = useQuery({ queryKey: ['robot-revisions', sessionId], queryFn: ({ signal }) => analysisApi.revisions(sessionId, signal) });
  const signals = useInfiniteQuery({ queryKey: ['binding-signals', sessionId, search], initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => logsApi.signals(sessionId, search, pageParam, signal), getNextPageParam: page => page.next_offset ?? undefined });
  const form = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema), defaultValues: {
    signal: String(initialSignalId), component: selection?.componentId ?? (selection ? 'selected_part' : ''), meaning: 'context', threshold: '', unit: '',
  } });
  const meaning = form.watch('meaning');
  const items = signals.data?.pages.flatMap(page => page.items) ?? [];
  const save = useMutation({ mutationFn: async (value: z.infer<typeof schema>) => {
    if (!model.data) throw new Error('Wait for the robot model to finish loading.');
    if (model.data.kind !== modelKind) throw new Error('Open your robot model in View options before confirming this assignment.');
    let nextMap = map;
    let componentId = value.component;
    if (componentId === 'selected_part') {
      if (!selection) throw new Error('Click the part on the robot, then assign it.');
      componentId = `part_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
      nextMap = { ...map, components: [...map.components, { id: componentId, name: selection.name, subsystem: 'Robot', description: '', mapping_note: 'Confirmed in Debrief.',
        cad_paths: model.data.kind === 'cad' ? [selection.path] : [], placeholder_paths: model.data.kind === 'placeholder' ? [selection.path] : [] }] };
    } else if (selection) {
      nextMap = { ...map, components: map.components.map(component => component.id !== componentId ? component : {
        ...component,
        cad_paths: modelKind === 'cad' ? [...new Set([...component.cad_paths, selection.path])] : component.cad_paths,
        placeholder_paths: modelKind === 'placeholder' ? [...new Set([...component.placeholder_paths, selection.path])] : component.placeholder_paths,
      }) };
    }
    const signalId = Number(value.signal);
    const current = revisions.data?.[0];
    const signal = items.find(item => item.id === signalId);
    const threshold = value.meaning === 'voltage' ? Number(value.threshold) : null;
    const revision = await analysisApi.saveRevision(sessionId, {
      model_asset_id: modelAssetId ?? null,
      name: 'Robot configuration', model_fingerprint: model.data.fingerprint, hierarchy_key: nextMap.cad_hierarchy_key ?? 'placeholder',
      components: nextMap.components.map(item => ({ id: item.id, name: item.name, cad_paths: item.cad_paths, placeholder_paths: item.placeholder_paths })),
      bindings: [...(current?.model_fingerprint === model.data.fingerprint ? current.bindings : []).filter(item => item.signal_id !== signalId), {
        signal_id: signalId, component_id: componentId, meaning: value.meaning, semantics: 'unknown',
        unit: value.meaning === 'voltage' ? 'V' : signal?.unit || null, threshold, minimum_duration_ms: 250, minimum_samples: 2,
      }],
    });
    onChangeMap(nextMap);
    return revision;
  }, onSuccess: onSaved });
  return <Dialog open onOpenChange={open => { if (!open && !save.isPending) onClose(); }}><DialogContent className="settings-dialog" showCloseButton={!save.isPending}>
    <DialogHeader><DialogTitle>Connect a reading to a part</DialogTitle><DialogDescription>Confirm the physical part yourself. A similar CAD name does not establish which device produced the reading.</DialogDescription></DialogHeader>
    <form noValidate onSubmit={form.handleSubmit(value => save.mutate(value))}><FieldSet disabled={save.isPending} aria-busy={save.isPending}><FieldGroup>
      <Field><FieldLabel htmlFor="binding-search">Find a recorded signal</FieldLabel><Input id="binding-search" type="search" value={search} onChange={event => setSearch(event.target.value)} /></Field>
      <Field data-invalid={Boolean(form.formState.errors.signal)}><FieldLabel htmlFor="binding-signal">Recorded signal</FieldLabel><select className="form-select" id="binding-signal" aria-invalid={Boolean(form.formState.errors.signal)} aria-describedby="binding-signal-error" {...form.register('signal')}>
        {!items.some(item => item.id === initialSignalId) && <option value={initialSignalId}>Selected finding's signal</option>}
        {items.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
      </select><FieldError id="binding-signal-error" errors={[form.formState.errors.signal]} />{signals.hasNextPage && <Button type="button" variant="ghost" disabled={signals.isFetchingNextPage} onClick={() => { void signals.fetchNextPage(); }}>More signals</Button>}</Field>
      <Field data-invalid={Boolean(form.formState.errors.component)}><FieldLabel htmlFor="binding-component">Physical part</FieldLabel><select className="form-select" id="binding-component" aria-invalid={Boolean(form.formState.errors.component)} aria-describedby="binding-component-help binding-component-error" {...form.register('component')}>
        <option value="">Choose a component</option>{selection && !selection.componentId && <option value="selected_part">Selected part: {selection.name}</option>}
        {map.components.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
      </select><FieldDescription id="binding-component-help">{selection ? `Selected on the robot: ${selection.name}. ` : ''}To use a different CAD part, close this dialog, click that part on the robot, then assign it.</FieldDescription><FieldError id="binding-component-error" errors={[form.formState.errors.component]} /></Field>
      <details><summary>Optional status check</summary><FieldGroup className="review-form">
        <Field><FieldLabel htmlFor="binding-meaning">What does this reading mean?</FieldLabel><select className="form-select" id="binding-meaning" {...form.register('meaning')}>
          <option value="context">Recorded context only</option><option value="connected">True means connected</option><option value="valid">True means sensor valid</option><option value="fault">True means a fault</option><option value="brownout">True means brownout</option><option value="voltage">Voltage in volts</option>
        </select></Field>
        {meaning === 'voltage' && <><Field data-invalid={Boolean(form.formState.errors.unit)}><FieldLabel htmlFor="binding-unit">Confirmed unit</FieldLabel><Input id="binding-unit" placeholder="V" aria-invalid={Boolean(form.formState.errors.unit)} aria-describedby="binding-unit-error" {...form.register('unit')} /><FieldError id="binding-unit-error" errors={[form.formState.errors.unit]} /></Field><Field data-invalid={Boolean(form.formState.errors.threshold)}><FieldLabel htmlFor="binding-threshold">Flag voltage below</FieldLabel><Input id="binding-threshold" type="number" step="any" aria-invalid={Boolean(form.formState.errors.threshold)} aria-describedby="binding-threshold-error" {...form.register('threshold')} /><FieldError id="binding-threshold-error" errors={[form.formState.errors.threshold]} /></Field></>}
        <p className="log-hint">Status checks require at least two recorded samples over 250 milliseconds. They do not infer a disconnect from unchanged or missing samples.</p>
      </FieldGroup></details>
      <p className="log-hint">Confirming saves a new configuration and runs the basic checks again. Existing reports keep their original assignments.</p>
      <div className="log-actions"><Button disabled={save.isPending || !model.data || !revisions.data} type="submit">{save.isPending ? 'Saving...' : 'Confirm assignment and check again'}</Button><Button type="button" variant="ghost" disabled={save.isPending} onClick={onClose}>Cancel</Button></div>
    </FieldGroup></FieldSet></form>
    {save.error && <ErrorNotice error={save.error} />}
    {model.error && <ErrorNotice error={model.error} title="The robot model could not be checked" onRetry={() => { void model.refetch(); }} />}
    {signals.error && <ErrorNotice error={signals.error} title="Signals could not be loaded" onRetry={() => { void signals.refetch(); }} />}
    {revisions.error && <ErrorNotice error={revisions.error} title="Existing assignments could not be loaded" onRetry={() => { void revisions.refetch(); }} />}
  </DialogContent></Dialog>;
}
