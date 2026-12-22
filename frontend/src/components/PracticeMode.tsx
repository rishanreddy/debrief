import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { ArrowLeft, Headset, RotateCcw, X } from 'lucide-react';
import type { RobotSceneController } from '../aframe/RobotSceneController';
import { modelAssets } from '../services/modelAssets';
import { useDiagnostics } from '../services/useDiagnostics';
import type { ComponentMap, InspectionState, ModelState, NodeInfo, RenderStats, SelectedObject, XRState } from '../types/viewer';
import { ComponentInspector } from './ComponentInspector';
import { DiagnosticPanel } from './DiagnosticPanel';
import { PreparingRobot, RobotViewer } from './LazyRobotViewer';
import { Button } from './ui/button';

/**
 * The robot with made-up problems, to learn how Debrief points to a part. Nothing here comes from a
 * team's logs; a saved report is shown on its log's page.
 */
export function PracticeMode() {
  const [, setParameters] = useSearchParams();
  const diagnostics = useDiagnostics();
  // Practise on the team's own model when it has one. Without one, the viewer looks for an installed
  // model and then shows the practice robot, so it starts only once this answer is in.
  const uploaded = useQuery({ queryKey: ['model-choice'], queryFn: ({ signal }) => modelAssets.current(signal) });
  const asset = uploaded.data?.asset;
  const controller = useRef<RobotSceneController | null>(null);
  const [modelState, setModelState] = useState<ModelState>({ kind: 'loading', message: 'Preparing your robot...' });
  const [xr, setXR] = useState<XRState>({ kind: 'checking' });
  const [selection, setSelection] = useState<SelectedObject | null>(null);
  const [nodes, setNodes] = useState<NodeInfo[]>([]);
  const [map, setMap] = useState<ComponentMap | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedFaultId, setSelectedFaultId] = useState<string | null>(null);
  const [showParts, setShowParts] = useState(false);
  const [showDemos, setShowDemos] = useState(false);
  const [inspection, setInspection] = useState<InspectionState>({ isolated: false, hiddenMeshes: 0, quality: 'balanced' });
  const [stats, setStats] = useState<RenderStats | null>(null);
  const ready = modelState.kind === 'ready';
  const findings = diagnostics.report?.findings ?? [];

  function selectFault(id: string) {
    const baseId = id.split('::')[0] ?? id;
    const finding = findings.find(candidate => candidate.id === id || candidate.id.startsWith(`${baseId}::`));
    if (!finding) return;
    setSelectedFaultId(baseId);
    if (finding.component_id) controller.current?.selectComponent(finding.component_id, true);
  }
  function onSelection(next: SelectedObject | null) {
    setSelection(next);
    const fault = findings.find(candidate => candidate.component_id === next?.componentId);
    if (fault) setSelectedFaultId(fault.id.split('::')[0] ?? fault.id);
  }
  async function activateScenario(id: string) {
    const report = await diagnostics.activate(id);
    if (!report) return;
    const finding = report.findings[0];
    setSelectedFaultId(finding?.id ?? null);
    if (finding) controller.current?.selectComponent(finding.component_id);
    else controller.current?.clearSelection();
  }

  return <main id="main-content" tabIndex={-1} className="workspace simple-inspection">
    <Button variant="ghost" className="inspection-back" onClick={() => setParameters({ view: 'settings', section: 'robot' })}>
      <ArrowLeft data-icon="inline-start" />Back to settings</Button>
    <div className="workspace-heading">
      <div className="workspace-title"><h1>Practice mode</h1><p>Click a part, or try a made-up problem. Nothing here comes from your logs.</p></div>
      <div className="inspection-actions">
        <Button variant="outline" aria-expanded={showParts} aria-controls="part-browser" onClick={() => setShowParts(value => !value)}>Find a part</Button>
        <Button variant="ghost" aria-expanded={showDemos} onClick={() => setShowDemos(value => !value)}>Demo problems</Button>
        {/* Only a headset browser can do this, so elsewhere there is nothing to offer. */}
        {xr.kind === 'available' && <Button variant="outline" disabled={!ready} onClick={() => { void controller.current?.enterVR(); }}>
          <Headset data-icon="inline-start" />Enter VR</Button>}
      </div>
    </div>
    {diagnostics.error && <div className="notice error-notice" role="alert"><span>{diagnostics.error} Keep Debrief open, then try again.</span>
      <Button variant="ghost" onClick={() => { void diagnostics.refresh(); }}>Reconnect</Button></div>}
    {notice && <div className="notice" role="status"><span>{notice}</span>
      <button type="button" className="icon-button" aria-label="Dismiss notice" onClick={() => setNotice(null)}><X size={15} /></button></div>}
    <div className="dashboard-grid">
      <div className="main-column">
        {uploaded.isPending ? <PreparingRobot /> : <RobotViewer controllerRef={controller} report={diagnostics.report}
          source={asset ? { modelUrl: asset.model_url, mappingUrl: asset.mapping_url } : undefined}
          scenarios={diagnostics.scenarios} connection={diagnostics.connection} busy={diagnostics.busy}
          inspection={inspection} stats={stats} onInspection={setInspection} onPerformance={setStats}
          modelState={modelState} selection={selection} onModelState={setModelState} onSelection={onSelection}
          onXRState={setXR} onNotice={setNotice} onHierarchy={(nextNodes, nextMap) => { setNodes(nextNodes); setMap(nextMap); }}
          onScenario={id => { void activateScenario(id); }} onClearFaults={() => { void activateScenario('healthy'); }} onFault={selectFault} />}
        {showDemos && <section className="demo-controls panel" aria-label="Demonstration controls">
          <div className="demo-controls-heading"><div><h2>Try a demo problem</h2><p>Practice finding a problem on the robot.</p></div>
            <span className="demo-label">Demo data only</span></div>
          <div className="scenario-buttons">
            {diagnostics.scenarios.filter(scenario => scenario.id !== 'healthy').map(scenario => <button type="button" key={scenario.id}
              className="scenario-button" disabled={diagnostics.busy || !ready} aria-pressed={diagnostics.report?.scenario_id === scenario.id}
              onClick={() => { void activateScenario(scenario.id); }}>{scenario.name}</button>)}
            <button type="button" className="clear-faults-button" disabled={diagnostics.busy || !findings.length}
              onClick={() => { void activateScenario('healthy'); }}><RotateCcw size={15} />Clear faults</button>
          </div>
        </section>}
        {selection && !showParts && <div className="selected-part-summary"><p>Selected: {selection.name}</p>
          <Button variant="ghost" onClick={() => setShowParts(true)}>Part details</Button></div>}
      </div>
      <DiagnosticPanel report={diagnostics.report} connection={diagnostics.connection} selectedFaultId={selectedFaultId} onFault={selectFault} />
    </div>
    {showParts && <div id="part-browser"><ComponentInspector nodes={nodes} map={map} selection={selection}
      findings={findings.flatMap(item => item.component_id ? [{ ...item, component_id: item.component_id }] : [])}
      isCAD={modelState.kind === 'ready' && modelState.modelKind === 'cad'}
      onChangeMap={nextMap => controller.current?.setComponentMap(nextMap)} onRestoreMap={() => controller.current?.restoreConfiguredMap()}
      onSelectNode={path => controller.current?.selectNode(path)} onSelectComponent={id => controller.current?.selectComponent(id)}
      onFocus={() => controller.current?.focusSelection()} onClear={() => controller.current?.clearSelection()} /></div>}
  </main>;
}
