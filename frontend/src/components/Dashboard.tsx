import { useRef, useState } from 'react';
import { Cable, ChevronRight, CircleHelp, Headset, LoaderCircle, Radio, RotateCcw, Unplug, X } from 'lucide-react';
import { RobotSceneController } from '../aframe/RobotSceneController';
import { useDiagnostics } from '../services/useDiagnostics';
import type { ComponentMap, ModelState, NodeInfo, SelectedObject, XRState, InspectionState, RenderStats } from '../types/viewer';
import { RobotViewer } from './RobotViewer';
import { DiagnosticPanel } from './DiagnosticPanel';
import { ComponentInspector } from './ComponentInspector';

function Brand() {
  return <div className="brand"><div className="brand-symbol"><svg viewBox="0 0 40 40" fill="none" aria-hidden="true">
    <path d="m20 5 13 7.5v15L20 35 7 27.5v-15Z" stroke="currentColor" strokeWidth="1.6" />
    <path d="m7 12.5 13 7.5 13-7.5M20 20v15M13.5 8.75l13 7.5v15" stroke="currentColor" strokeWidth="1.6" /></svg></div>
    <div><span>RoboDiag <strong>VR</strong></span><p>Robot diagnostic workspace</p></div></div>;
}

export function Dashboard() {
  const diagnostics = useDiagnostics();
  const controllerRef = useRef<RobotSceneController | null>(null);
  const [modelState, setModelState] = useState<ModelState>({ kind: 'loading', message: 'Initializing 3D workspace...' });
  const [xrState, setXRState] = useState<XRState>({ kind: 'checking' });
  const [selection, setSelection] = useState<SelectedObject | null>(null);
  const [nodes, setNodes] = useState<NodeInfo[]>([]);
  const [map, setMap] = useState<ComponentMap | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedFaultId, setSelectedFaultId] = useState<string | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const [inspection, setInspection] = useState<InspectionState>({ isolated: false, hiddenMeshes: 0, quality: 'balanced' });
  const [stats, setStats] = useState<RenderStats | null>(null);

  function selectFault(id: string) {
    const finding = diagnostics.report?.findings.find(candidate => candidate.id === id);
    if (!finding) return;
    setSelectedFaultId(id); controllerRef.current?.selectComponent(finding.component_id, true);
  }
  async function activateScenario(id: string) {
    const report = await diagnostics.activate(id);
    if (!report) return;
    const finding = report.findings[0];
    setSelectedFaultId(finding?.id ?? null);
    if (finding) controllerRef.current?.selectComponent(finding.component_id);
    else controllerRef.current?.clearSelection();
  }
  function onSelection(next: SelectedObject | null) {
    setSelection(next);
    const fault = diagnostics.report?.findings.find(candidate => candidate.component_id === next?.componentId);
    if (fault) setSelectedFaultId(fault.id);
  }
  const ready = modelState.kind === 'ready';
  const vrEnabled = xrState.kind === 'available' && ready;
  return <div className="app-shell">
    <header className="app-header"><Brand /><div className="header-actions">
      <span className={`connection-status ${diagnostics.connection}`}><span className="status-dot" />
        {diagnostics.connection === 'connected' ? 'Backend connected' : diagnostics.connection === 'connecting' ? 'Connecting...' : 'Backend offline'}</span>
      <span className="mode-badge"><span className="status-dot amber" />Simulation mode</span>
      <button className="button vr-button" disabled={!vrEnabled} title={xrState.kind === 'unavailable' ? xrState.reason : 'Enter immersive VR'}
        onClick={() => { void controllerRef.current?.enterVR(); }}><Headset size={17} />{xrState.kind === 'checking' ? 'Checking VR...' : 'Enter VR'}</button>
      <button className="icon-button help-button" aria-label="Open setup and controls help" onClick={() => setShowHelp(true)}><CircleHelp size={19} /></button>
    </div></header>
    <main className="workspace">
      <div className="workspace-heading"><div className="workspace-title"><span className="breadcrumb">Workspace <ChevronRight size={13} /> FRC robot</span>
        <h1>Robot inspection</h1><p>Trace a simulated fault to the part that needs your attention.</p></div>
        <div className="workspace-note"><Radio size={16} /><span>Demo diagnostics<br /><small>No robot telemetry connected</small></span></div></div>
      {diagnostics.error && <div className="notice error-notice" role="alert"><Unplug size={17} /><span>{diagnostics.error} Start FastAPI or check the API proxy.</span>
        <button className="text-button" onClick={() => { void diagnostics.refresh(); }}>Reconnect</button></div>}
      {notice && <div className="notice" role="status"><CircleHelp size={17} /><span>{notice}</span><button className="icon-button" aria-label="Dismiss notice" onClick={() => setNotice(null)}><X size={15} /></button></div>}
      <div className="dashboard-grid"><div className="main-column">
        <RobotViewer controllerRef={controllerRef} report={diagnostics.report} scenarios={diagnostics.scenarios} connection={diagnostics.connection}
          inspection={inspection} stats={stats} onInspection={setInspection} onPerformance={setStats}
          busy={diagnostics.busy} modelState={modelState} selection={selection} onModelState={setModelState} onSelection={onSelection}
          onXRState={setXRState} onNotice={setNotice} onHierarchy={(nextNodes, nextMap) => { setNodes(nextNodes); setMap(nextMap); }}
          onScenario={id => { void activateScenario(id); }} onClearFaults={() => { void activateScenario('healthy'); }} onFault={selectFault} />
        <section className="demo-controls panel" aria-label="Demonstration controls"><div className="demo-controls-heading"><div><h2>Simulate a failure</h2><p>See the diagnostic and its location on the robot.</p></div>
          <span className="demo-label">Demo data only</span></div><div className="scenario-buttons">
          {diagnostics.scenarios.filter(scenario => scenario.id !== 'healthy').map(scenario => <button key={scenario.id} disabled={diagnostics.busy || !ready}
            title={scenario.description} aria-pressed={diagnostics.report?.scenario_id === scenario.id} className={`scenario-button ${diagnostics.report?.scenario_id === scenario.id ? 'active' : ''}`}
            onClick={() => { void activateScenario(scenario.id); }}>
            {diagnostics.busy && diagnostics.report?.scenario_id === scenario.id ? <LoaderCircle size={17} className="animate-spin" />
              : scenario.id === 'motor_disconnect' ? <Unplug size={17} /> : scenario.id === 'drivetrain_issue' ? <Cable size={17} /> : <Radio size={17} />}
            {scenario.name}</button>)}
          <button className="clear-faults-button" disabled={diagnostics.busy || !diagnostics.report?.findings.length} onClick={() => { void activateScenario('healthy'); }}><RotateCcw size={15} />Clear faults</button>
          {!diagnostics.scenarios.length && <p className="quiet-text">Connect the backend to load demonstration scenarios.</p>}
        </div></section>
      </div><DiagnosticPanel report={diagnostics.report} connection={diagnostics.connection} selectedFaultId={selectedFaultId} onFault={selectFault} /></div>
      <ComponentInspector nodes={nodes} map={map} selection={selection} findings={diagnostics.report?.findings ?? []}
        isCAD={modelState.kind === 'ready' && modelState.modelKind === 'cad'}
        onChangeMap={nextMap => controllerRef.current?.setComponentMap(nextMap)} onRestoreMap={() => controllerRef.current?.restoreConfiguredMap()}
        onSelectNode={path => controllerRef.current?.selectNode(path)} onSelectComponent={id => controllerRef.current?.selectComponent(id)}
        onFocus={() => controllerRef.current?.focusSelection()} onClear={() => controllerRef.current?.clearSelection()} />
      <footer className="workspace-footer"><span>RoboDiag VR <span className="footer-version">v0.1</span></span>
        <span>{xrState.kind === 'unavailable' ? xrState.reason : xrState.kind === 'available' ? 'Immersive VR available in this browser' : 'Desktop 3D and WebXR inspection'}</span>
        <button className="text-button" onClick={() => setShowHelp(true)}>Setup & controls</button></footer>
    </main>
    {showHelp && <div className="modal-backdrop" onClick={() => setShowHelp(false)}><section className="help-modal panel" role="dialog" aria-modal="true" aria-label="Setup and controls help" onClick={event => event.stopPropagation()}>
      <div className="panel-heading"><h2>Setup & controls</h2><button className="icon-button" aria-label="Close help" onClick={() => setShowHelp(false)}><X size={18} /></button></div>
      <div className="help-content"><h3>Desktop inspection</h3><p>Drag to orbit, scroll or pinch to zoom, and click to select a part. Use the hierarchy for hidden parts. R resets the model and camera. Escape clears selection.</p>
        <h3>Quest 2</h3><p>Open this page through a trusted HTTPS address in Quest Browser, then select Enter VR. Use either controller's trigger to select parts and operate the floating panels.</p>
        <p>Hold one controller grip to move the robot. Hold both grips to resize and turn it. Y resets the model; B shows all parts; A places the panels in front of you. Isolate and Hide part let you inspect internal components. Exit VR returns to this dashboard.</p>
        <h3>Your team's CAD model</h3><p>Replace the contents of <code>frontend/public/models/robot/</code> with one glTF or GLB export and its buffers and textures. Keep their relative paths. Any filename works.</p>
        <p>Reload the page. Use Team component setup below the inspector to assign CAD parts to motor and sensor roles. Download the mapping to share it with your team and Quest. Confirm the supplied demo assignments before using them.</p>
        <p>The app loads your original export directly. It preserves the CAD hierarchy and triangles. Balanced and Detail change rendering resolution, and Isolate only changes visibility.</p>
        <h3>Demonstration data</h3><p>Every finding is simulated. Scenarios replace the active report and are shared by clients connected to this server. Actual robot log analysis and AI are planned.</p>
        <p>See the repository README for exact server and HTTPS commands. Physical Quest 2 compatibility and frame rate still need headset testing.</p></div>
    </section></div>}
  </div>;
}
