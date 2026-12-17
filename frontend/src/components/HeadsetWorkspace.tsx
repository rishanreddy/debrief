import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { RobotSceneController } from '../aframe/RobotSceneController';
import { analysisApi } from '../services/analysis';
import { modelAssets } from '../services/modelAssets';
import { reportMapping } from '../services/sceneMappings';
import { sceneReport } from '../services/sceneReport';
import { useDiagnostics } from '../services/useDiagnostics';
import type { ComponentMap, InspectionState, ModelState, NodeInfo, RenderStats, SelectedObject, XRState } from '../types/viewer';
import type { ModelSource, VRLibrary, VRWorkspaceStatus } from '../types/vr';
import type { HeadsetReport } from '../types/headset';
import { ErrorNotice } from './ErrorNotice';
import { RobotViewer } from './LazyRobotViewer';
import { Button } from './ui/button';

export type HeadsetTarget = { kind: 'report'; id: string } | { kind: 'practice' };
type ResolvedSource = { kind: 'waiting' } | { kind: 'ready'; source: ModelSource | undefined };

export function HeadsetWorkspace({ target, reports, library, local, onReport, onPractice, onRefresh, onBack }: {
  target: HeadsetTarget; reports: HeadsetReport[]; library: VRLibrary; local: boolean;
  onReport: (id: string) => void; onPractice: () => void; onRefresh: () => void; onBack: () => void;
}) {
  const controller = useRef<RobotSceneController | null>(null);
  const [model, setModel] = useState<ModelState>({ kind: 'loading', message: 'Opening your robot...' });
  const [xr, setXR] = useState<XRState>({ kind: 'checking' });
  const [nodes, setNodes] = useState<NodeInfo[]>([]);
  const [map, setMap] = useState<ComponentMap | null>(null);
  const [selection, setSelection] = useState<SelectedObject | null>(null);
  const [inspection, setInspection] = useState<InspectionState>({ isolated: false, hiddenMeshes: 0, quality: 'balanced' });
  const [stats, setStats] = useState<RenderStats | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  // Keep the scene mounted while another immutable report or CAD asset is fetched.
  const [resolved, setResolved] = useState<ResolvedSource>({ kind: 'waiting' });
  const applied = useRef('');
  const practice = target.kind === 'practice';
  const reportId = target.kind === 'report' ? target.id : null;
  // Clears the last report's findings and location before another one is shown.
  function leaveReport(next: string | null) {
    controller.current?.prepareReportChange(); setActiveId(null); applied.current = ''; current.current = next;
  }
  // The computer (or Back) can change the report too. A layout effect runs before the viewer's own.
  const current = useRef(reportId);
  useLayoutEffect(() => { if (current.current !== reportId) leaveReport(reportId); });
  const diagnostics = useDiagnostics(practice);
  const report = useQuery({ queryKey: ['analysis-report', reportId], enabled: reportId !== null,
    queryFn: ({ signal }) => { if (!reportId) throw new Error('Choose a saved report.'); return analysisApi.report(reportId, signal); } });
  const assetId = reports.find(item => item.id === reportId)?.model_asset_id ?? report.data?.model_asset_id ?? null;
  const asset = useQuery({ queryKey: ['model-asset', assetId], enabled: !practice && assetId !== null,
    queryFn: ({ signal }) => { if (!assetId) throw new Error('Choose a CAD model.'); return modelAssets.get(assetId, signal); } });
  const identity = useQuery({ queryKey: ['robot-model', assetId], enabled: !practice && report.isSuccess,
    queryFn: ({ signal }) => analysisApi.model(signal, assetId) });
  const data = practice ? undefined : report.data;
  const modelUrl = !practice ? asset.data?.model_url : undefined;
  const mappingUrl = !practice ? asset.data?.mapping_url : undefined;
  const canOpen = practice || Boolean(data && identity.data && (assetId !== null ? asset.data : identity.data.kind === 'cad'));
  useEffect(() => {
    if (!canOpen) return;
    const source = modelUrl && mappingUrl ? { modelUrl, mappingUrl } : undefined;
    setResolved(previous => previous.kind === 'ready' && previous.source?.modelUrl === source?.modelUrl
      && previous.source?.mappingUrl === source?.mappingUrl ? previous : { kind: 'ready', source });
  }, [canOpen, modelUrl, mappingUrl]);
  const kind = model.kind === 'ready' ? model.modelKind : null;
  const mapping = data && map && kind && identity.data?.kind === kind
    ? reportMapping({ report: data, map, nodes, kind, fingerprint: identity.data.fingerprint }) : null;
  const scene = practice ? diagnostics.report : data ? sceneReport(data, mapping?.confirmed ?? false, null, mapping?.suggested ?? false) : null;
  const active = data?.findings.find(item => item.id === activeId) ?? data?.findings[0];
  useEffect(() => {
    if (!mapping || !map || !kind || !identity.data || !data) return;
    const signature = `${data.id}:${kind}:${identity.data.fingerprint}:${map.cad_hierarchy_key}`;
    if (applied.current === signature) return;
    applied.current = signature;
    controller.current?.setComponentMap(mapping.map, { persist: false });
  }, [mapping, map, kind, identity.data, data]);
  useEffect(() => {
    if (!kind || !mapping || !active) return;
    const id = mapping.confirmed && active.components.length ? active.components[0]?.id : mapping.suggested ? active.suggested_parts[0]?.id : null;
    if (id) controller.current?.selectComponent(id); else controller.current?.clearSelection();
  }, [kind, mapping?.confirmed, mapping?.suggested, active]);
  const sceneId = !practice ? scene?.findings.find(item => item.id.split('::')[0] === active?.id)?.id ?? null : null;
  // The 3D view arrives after the page, so showing a finding also waits for the model kind it reports.
  useEffect(() => { if (!practice) controller.current?.showFinding(sceneId); }, [practice, sceneId, kind]);
  function chooseReport(id: string) {
    if (!reports.some(item => item.id === id)) return;
    leaveReport(id); onReport(id);
  }
  function choosePractice() {
    leaveReport(null); onPractice();
  }
  async function activate(id: string) {
    const result = await diagnostics.activate(id);
    const finding = result?.findings[0];
    if (finding) controller.current?.selectComponent(finding.component_id); else controller.current?.clearSelection();
  }
  const error = practice ? null : report.error ?? asset.error ?? identity.error;
  const sourceMatches = resolved.kind === 'ready' && resolved.source?.modelUrl === modelUrl && resolved.source?.mappingUrl === mappingUrl;
  const missingCAD = !practice && identity.data?.kind === 'placeholder' && assetId === null;
  const workspaceStatus: VRWorkspaceStatus = error ? { kind: 'error', message: error.message }
    : missingCAD ? { kind: 'error', message: 'This report has no robot CAD. Add the original CAD on the computer, then retry.' }
      : model.kind === 'error' ? { kind: 'error', message: model.message }
        : !canOpen || !sourceMatches || model.kind !== 'ready' ? { kind: 'loading', message: 'Opening the saved report and its original robot CAD...' }
          : { kind: 'ready' };
  const busy = practice ? diagnostics.busy : workspaceStatus.kind !== 'ready';
  function retry() {
    if (missingCAD) onRefresh();
    if (!practice) { void report.refetch(); if (assetId) void asset.refetch(); void identity.refetch(); }
    if (model.kind === 'error') void controller.current?.loadModel('cad', practice);
  }
  return <section className="headset-view" aria-label={practice ? 'Practice robot in VR' : 'Report in VR'}>
    <div className="headset-launch-actions">
      <Button disabled={xr.kind !== 'available' || workspaceStatus.kind !== 'ready'} title={xr.kind === 'unavailable' ? xr.reason : 'Open immersive VR'}
        onClick={() => { void controller.current?.enterVR(); }}>Enter VR</Button>
      <Button variant="outline" onClick={onBack}>All reports</Button>
      {local && <Button variant="ghost" asChild><Link to={data ? `/?view=logs&log=${data.session_id}` : '/?view=robot'}>View on computer</Link></Button>}
    </div>
    <p className="log-hint">In VR, point and pull a trigger to choose. Hold a grip to move the robot. Hold both grips to resize it. Select Reports to switch logs.</p>
    {practice && <p className="log-hint">Demo data only. These problems are made up to practice with; they say nothing about your robot.</p>}
    {data?.sample_data && <p className="log-hint">Sample log, for practice. These findings do not describe your robot.</p>}
    {xr.kind === 'unavailable' && <p className="log-hint" role="status">{xr.reason}</p>}
    {notice && <p className="log-hint" role="status">{notice}</p>}
    {error && <ErrorNotice error={error} title="This report could not be opened" onRetry={retry} />}
    {practice && diagnostics.error && <ErrorNotice error={new Error(diagnostics.error)} onRetry={() => { void diagnostics.refresh(); }} />}
    {!practice && !canOpen && !error && <p className="log-hint" role="status">{identity.data?.kind === 'placeholder' && assetId === null
      ? 'This report has no robot CAD. Add your original CAD on the computer to inspect it in VR. Your findings remain available below.' : 'Opening your report and its original robot CAD...'}</p>}
    {resolved.kind === 'ready' && <RobotViewer controllerRef={controller} report={scene} scenarios={practice ? diagnostics.scenarios : []}
      connection={practice ? diagnostics.connection : error ? 'disconnected' : data ? 'connected' : 'connecting'} busy={busy}
      mode="review" source={resolved.source} library={library}
      onReport={chooseReport} onPractice={choosePractice} onRefreshReports={onRefresh}
      workspaceStatus={workspaceStatus} onRetryWorkspace={retry}
      modelState={model} selection={selection} inspection={inspection} stats={stats} onInspection={setInspection} onPerformance={setStats}
      onModelState={value => { if (value.kind === 'loading') applied.current = ''; setModel(value); }} onSelection={setSelection} onXRState={setXR}
      onNotice={setNotice} onHierarchy={(value, next) => { setNodes(value); setMap(next); }} onScenario={id => { if (practice) void activate(id); }}
      onClearFaults={() => { if (practice) void activate('healthy'); }} onFault={id => {
        if (practice) { const finding = diagnostics.report?.findings.find(item => item.id === id); if (finding) controller.current?.selectComponent(finding.component_id); }
        else setActiveId(id.split('::')[0] ?? id);
      }} />}
    {data && <ul className="headset-findings" aria-label="Findings">
      {data.findings.length === 0 && <li>No issue was found in the assessed data. This does not establish that the robot is healthy.</li>}
      {data.findings.map(finding => <li key={finding.id}>
        <Button variant={finding.id === active?.id ? 'default' : 'outline'} aria-pressed={finding.id === active?.id} onClick={() => setActiveId(finding.id)}>
          {finding.severity.toUpperCase()}: {finding.title}</Button>
        {finding.id === active?.id && <p>{finding.observation}</p>}
      </li>)}
    </ul>}
    {practice && <div className="flex flex-wrap gap-2" aria-label="Demonstration problems" role="group">
      {diagnostics.scenarios.filter(item => item.id !== 'healthy').map(item => <Button key={item.id} variant="outline" disabled={busy}
        onClick={() => { void activate(item.id); }}>{item.name}</Button>)}
      <Button variant="ghost" disabled={diagnostics.busy || !diagnostics.report?.findings.length} onClick={() => { void activate('healthy'); }}>Clear faults</Button>
    </div>}
  </section>;
}
