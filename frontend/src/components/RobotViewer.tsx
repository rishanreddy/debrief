import { useEffect, useLayoutEffect, useRef, type MutableRefObject } from 'react';
import { Box, Crosshair, Focus, Layers, LoaderCircle, Maximize2, Minus, MousePointer2,
  Plus, RotateCcw, TriangleAlert, X, Eye, EyeOff, Scan } from 'lucide-react';
import { RobotSceneController } from '../aframe/RobotSceneController';
import type { DemoScenario, DiagnosticReport } from '../types/diagnostics';
import type { ComponentMap, ConnectionState, ModelState, NodeInfo, SelectedObject, XRState, InspectionState, RenderStats } from '../types/viewer';

interface Props {
  controllerRef: MutableRefObject<RobotSceneController | null>;
  report: DiagnosticReport | null;
  scenarios: DemoScenario[];
  connection: ConnectionState;
  busy: boolean;
  modelState: ModelState;
  selection: SelectedObject | null;
  inspection: InspectionState;
  stats: RenderStats | null;
  onInspection: (state: InspectionState) => void;
  onPerformance: (stats: RenderStats) => void;
  onModelState: (state: ModelState) => void;
  onHierarchy: (nodes: NodeInfo[], map: ComponentMap) => void;
  onSelection: (selected: SelectedObject | null) => void;
  onXRState: (state: XRState) => void;
  onNotice: (notice: string | null) => void;
  onScenario: (id: string) => void;
  onClearFaults: () => void;
  onFault: (id: string) => void;
}

export function RobotViewer(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const controllerRef = props.controllerRef;
  useEffect(() => {
    if (!host.current) return;
    const controller = new RobotSceneController(host.current, {
      onModelState: state => latest.current.onModelState(state),
      onHierarchy: (nodes, map) => latest.current.onHierarchy(nodes, map),
      onSelection: selected => latest.current.onSelection(selected),
      onXRState: state => latest.current.onXRState(state),
      onNotice: notice => latest.current.onNotice(notice),
      onScenario: id => latest.current.onScenario(id),
      onClearFaults: () => latest.current.onClearFaults(),
      onFault: id => latest.current.onFault(id),
      onInspection: state => latest.current.onInspection(state),
      onPerformance: stats => latest.current.onPerformance(stats),
    });
    controllerRef.current = controller;
    controller.setDiagnostics(latest.current.report, latest.current.scenarios, latest.current.connection, latest.current.busy);
    return () => { controller.dispose(); controllerRef.current = null; };
  }, [controllerRef]);
  useLayoutEffect(() => {
    controllerRef.current?.setDiagnostics(props.report, props.scenarios, props.connection, props.busy);
  }, [controllerRef, props.report, props.scenarios, props.connection, props.busy]);
  const ready = props.modelState.kind === 'ready';
  return <section className="viewer-panel panel" ref={container} aria-label="Robot workspace">
    <div className="panel-heading viewer-heading">
      <div className="flex items-center gap-3"><Box size={19} className="text-sky-300" />
        <div><h2>Robot workspace</h2><p>{ready && props.modelState.kind === 'ready'
          ? props.modelState.modelKind === 'cad' ? 'Team CAD assembly' : 'Placeholder robot'
          : 'Interactive CAD inspection'}</p></div>
      </div>
      <div className="model-switch" aria-label="Choose robot model">
        <button disabled={props.modelState.kind === 'loading'} aria-pressed={ready && props.modelState.kind === 'ready' && props.modelState.modelKind === 'cad'}
          onClick={() => controllerRef.current?.loadModel('cad')}>Robot CAD</button>
        <button disabled={props.modelState.kind === 'loading'} aria-pressed={ready && props.modelState.kind === 'ready' && props.modelState.modelKind === 'placeholder'}
          onClick={() => controllerRef.current?.loadModel('placeholder')}>Demo robot</button>
      </div>
    </div>
    <div className="viewer-stage">
      <div ref={host} className="aframe-host" />
      <div className="viewer-tag"><span className="status-dot cyan" />{ready && props.modelState.kind === 'ready'
        ? `${props.modelState.parts.toLocaleString()} selectable ${props.modelState.parts === 1 ? 'part' : 'parts'}` : 'Preparing model'}</div>
      <div className="view-buttons" aria-label="Camera presets">
        <button disabled={!ready} onClick={() => controllerRef.current?.view('perspective')}>3D</button>
        <button disabled={!ready} onClick={() => controllerRef.current?.view('front')}>Front</button>
        <button disabled={!ready} onClick={() => controllerRef.current?.view('top')}>Top</button>
      </div>
      {props.modelState.kind === 'loading' && <div className="viewer-state" role="status"><LoaderCircle size={30} className="animate-spin" />
        <h3>Preparing your robot</h3><p>{props.modelState.message}</p></div>}
      {props.modelState.kind === 'error' && <div className="viewer-state error" role="alert"><TriangleAlert size={30} />
        <h3>Model could not be loaded</h3><p>{props.modelState.message}</p>
        <div className="flex gap-2"><button className="button" onClick={() => controllerRef.current?.loadModel('cad')}>Retry CAD</button>
          <button className="button primary" onClick={() => controllerRef.current?.loadModel('placeholder')}>Use demo robot</button></div></div>}
      {ready && <div className="viewer-tools" aria-label="Model controls">
        <button title="Zoom in" aria-label="Zoom in" onClick={() => controllerRef.current?.zoom(0.8)}><Plus size={18} /></button>
        <button title="Zoom out" aria-label="Zoom out" onClick={() => controllerRef.current?.zoom(1.25)}><Minus size={18} /></button>
        <span className="tool-divider" />
        <button title="Reset camera and model (R)" aria-label="Reset camera and model" onClick={() => controllerRef.current?.reset()}><RotateCcw size={17} /></button>
        <button title="Focus selected component" aria-label="Focus selected component" disabled={!props.selection}
          onClick={() => controllerRef.current?.focusSelection()}><Focus size={18} /></button>
        <button title="Fullscreen viewer" aria-label="Fullscreen viewer" disabled={!document.fullscreenEnabled} onClick={async () => {
          try {
            if (document.fullscreenElement) await document.exitFullscreen(); else await container.current?.requestFullscreen();
          } catch {
            props.onNotice('The browser could not open fullscreen. You can continue using the embedded viewer.');
          }
        }}><Maximize2 size={17} /></button>
      </div>}
      {props.selection && <div className="selection-chip"><Crosshair size={15} /><span>{props.selection.name}</span>
        <button aria-label="Clear component selection" onClick={() => controllerRef.current?.clearSelection()}><X size={14} /></button></div>}
    </div>
    <div className="inspection-toolbar" aria-label="Part inspection controls">
      <button className="text-button" disabled={!ready || !props.selection} aria-pressed={props.inspection.isolated}
        onClick={() => controllerRef.current?.isolateSelection()}><Scan size={14} />Isolate selection</button>
      <button className="text-button" disabled={!ready || !props.selection} onClick={() => controllerRef.current?.hideSelection()}><EyeOff size={14} />Hide selection</button>
      <button className="text-button" disabled={!ready || !props.inspection.isolated && !props.inspection.hiddenMeshes} onClick={() => controllerRef.current?.showAll()}><Eye size={14} />Show all</button>
      <label>Render quality<select aria-label="Render quality" value={props.inspection.quality}
        onChange={event => controllerRef.current?.setRenderQuality(event.target.value === 'detail' ? 'detail' : 'balanced')}>
        <option value="balanced">Balanced</option><option value="detail">Detail</option></select></label>
    </div>
    <div className="viewer-footer"><span><MousePointer2 size={14} /> Drag to orbit <span className="hint-separator">/</span> Scroll to zoom <span className="hint-separator">/</span> Click to inspect</span>
      <div className="legend"><span><i className="cyan" />Selected</span><span><i className="amber" />Warning</span><span><i className="red" />Critical</span></div></div>
    {ready && <div className="render-stats" aria-label="Rendering statistics"><span>Original CAD geometry</span><span>{props.stats
      ? `${props.stats.fps} render FPS · ${props.stats.calls.toLocaleString()} draws · ${(props.stats.triangles / 1e6).toFixed(2)}M triangles`
      : 'Measuring render loop...'}</span></div>}
    {props.modelState.kind === 'ready' && props.modelState.unmapped.length > 0 && <div className="mapping-warning"><Layers size={15} />
      {props.modelState.unmapped.length} logical components are unmapped. Select CAD parts and assign them in Team component setup below.</div>}
  </section>;
}
