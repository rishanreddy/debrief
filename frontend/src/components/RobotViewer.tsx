import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { Box, Crosshair, Focus, Layers, LoaderCircle, Maximize2, Minus, MousePointer2,
  Plus, RotateCcw, SlidersHorizontal, TriangleAlert, X, Eye, EyeOff, Scan } from 'lucide-react';
import { RobotSceneController } from '../aframe/RobotSceneController';
import { partLabel } from '../aframe/mapping';
import { headsetApi } from '../services/headset';
import type { DemoScenario, SceneReport } from '../types/diagnostics';
import type { ComponentMap, ConnectionState, ModelState, NodeInfo, SelectedObject, XRState, InspectionState, RenderStats, SelectionAnchor } from '../types/viewer';
import { Button } from './ui/button';
import { ToggleGroup, ToggleGroupItem } from './ui/toggle-group';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip';
import { PartCallout } from './PartCallout';
import type { ModelSource, VRLibrary, VRWorkspaceStatus } from '../types/vr';

interface Props {
  mode?: 'review' | 'inspect';
  source?: ModelSource;
  library?: VRLibrary;
  onReport?: (id: string) => void;
  onPractice?: () => void;
  onRefreshReports?: () => void;
  workspaceStatus?: VRWorkspaceStatus;
  onRetryWorkspace?: () => void;
  controllerRef: MutableRefObject<RobotSceneController | null>;
  report: SceneReport | null;
  scenarios: DemoScenario[];
  connection: ConnectionState;
  busy: boolean;
  modelState: ModelState;
  selection: SelectedObject | null;
  selectionCaption?: string;
  /** The shown finding's number, drawn as a balloon on its part. */
  calloutNumber?: number;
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
  const [options, setOptions] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLElement>(null);
  const selectionAnchor = useRef<SelectionAnchor>(null);
  const latest = useRef(props);
  latest.current = props;
  const controllerRef = props.controllerRef;
  useEffect(() => {
    if (!host.current) return;
    const probe = document.createElement('canvas');
    const graphics = probe.getContext('webgl2');
    if (!graphics) {
      latest.current.onModelState({ kind: 'error', message: '3D graphics are unavailable in this browser. Enable hardware acceleration or try another browser. Your saved reports are still available.' });
      latest.current.onXRState({ kind: 'unavailable', reason: 'This browser cannot open the 3D view.' });
      return;
    }
    graphics.getExtension('WEBGL_lose_context')?.loseContext();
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
      onSelectionAnchor: point => { selectionAnchor.current = point; },
      onQuestCheck: check => headsetApi.record(check).then(() => undefined),
      onReport: id => latest.current.onReport?.(id),
      onPractice: () => latest.current.onPractice?.(),
      onRefreshReports: () => latest.current.onRefreshReports?.(),
      onRetryWorkspace: () => latest.current.onRetryWorkspace?.(),
    }, props.source);
    controllerRef.current = controller;
    // The stage follows the page's light or dark theme, including a change while it is open.
    const dark = matchMedia('(prefers-color-scheme: dark)');
    const tone = () => {
      const chosen = document.documentElement.dataset.theme;
      controller.setStageTone(chosen === 'light' || chosen === 'dark' ? chosen : dark.matches ? 'dark' : 'light');
    };
    tone();
    dark.addEventListener('change', tone);
    const themeWatch = new MutationObserver(tone);
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    controller.setLibrary(latest.current.library);
    controller.setWorkspaceStatus(latest.current.workspaceStatus);
    controller.setDiagnostics(latest.current.report, latest.current.scenarios, latest.current.connection, latest.current.busy);
    return () => { dark.removeEventListener('change', tone); themeWatch.disconnect(); controller.dispose(); controllerRef.current = null; };
  }, [controllerRef]);
  useLayoutEffect(() => { controllerRef.current?.setSource(props.source); }, [controllerRef, props.source?.modelUrl, props.source?.mappingUrl]);
  useLayoutEffect(() => { controllerRef.current?.setLibrary(props.library); }, [controllerRef, props.library]);
  useLayoutEffect(() => { controllerRef.current?.setWorkspaceStatus(props.workspaceStatus); }, [controllerRef, props.workspaceStatus]);
  useLayoutEffect(() => {
    controllerRef.current?.setDiagnostics(props.report, props.scenarios, props.connection, props.busy);
  }, [controllerRef, props.report, props.scenarios, props.connection, props.busy]);
  const ready = props.modelState.kind === 'ready';
  const reviewing = props.mode === 'review';
  return <TooltipProvider delayDuration={500}><section className="viewer-panel panel" ref={container} aria-label="Robot workspace">
    {!reviewing && <div className="panel-heading viewer-heading">
      <div className="flex items-center gap-3"><span className="icon-tile"><Box aria-hidden="true" /></span>
        <div><h2>{reviewing ? 'Robot model' : 'Robot workspace'}</h2><p>{ready && props.modelState.kind === 'ready'
          ? props.modelState.modelKind === 'cad' ? 'Team CAD assembly' : 'Practice robot'
          : 'Interactive CAD inspection'}</p></div>
      </div>
      <Button variant="outline" size="sm" aria-expanded={options} aria-controls="robot-view-options" onClick={() => setOptions(value => !value)}>View options</Button>
    </div>}
    {options && !reviewing && <div id="robot-view-options" className="robot-view-options">
      <div className="model-switch" aria-label="Choose robot model">
        <button disabled={props.modelState.kind === 'loading'} aria-pressed={ready && props.modelState.kind === 'ready' && props.modelState.modelKind === 'cad'}
          onClick={() => controllerRef.current?.loadModel('cad')}>Robot CAD</button>
        <button disabled={props.modelState.kind === 'loading'} aria-pressed={ready && props.modelState.kind === 'ready' && props.modelState.modelKind === 'placeholder'}
          onClick={() => controllerRef.current?.loadModel('placeholder')}>Demo robot</button>
      </div>
    </div>}
    <div className="viewer-stage" data-mode={props.mode ?? 'inspect'}>
      <div ref={host} className="aframe-host" />
      {reviewing && <button type="button" className="view-options" aria-label="View options" aria-expanded={options} onClick={() => setOptions(value => !value)}><SlidersHorizontal aria-hidden="true" /></button>}
      {reviewing && !options && ready && props.modelState.kind === 'ready' && props.modelState.modelKind === 'placeholder' && <span className="model-kind">Practice robot</span>}
      {(!reviewing || options) && <div className="viewer-tag"><span className="status-dot cyan" />{ready && props.modelState.kind === 'ready'
        ? `${props.modelState.parts.toLocaleString()} selectable ${props.modelState.parts === 1 ? 'part' : 'parts'}` : 'Preparing model'}</div>}
      {options && <div className="view-buttons" aria-label="Camera presets">
        <button disabled={!ready} onClick={() => controllerRef.current?.view('perspective')}>3D</button>
        <button disabled={!ready} onClick={() => controllerRef.current?.view('front')}>Front</button>
        <button disabled={!ready} onClick={() => controllerRef.current?.view('top')}>Top</button>
      </div>}
      {props.modelState.kind === 'loading' && <div className="viewer-state" role="status"><LoaderCircle size={30} className="animate-spin" />
        <h3>Preparing your robot</h3><p>{props.modelState.message}</p></div>}
      {props.modelState.kind === 'error' && <div className="viewer-state error" role="alert"><TriangleAlert size={30} />
        <h3>Model could not be loaded</h3><p>{props.modelState.message}</p>
        <div className="flex gap-2">{controllerRef.current ? <><button className="button" onClick={() => controllerRef.current?.loadModel('cad')}>Retry CAD</button>
          {!reviewing && <button className="button primary" onClick={() => controllerRef.current?.loadModel('placeholder')}>Use demo robot</button>}</> : <Button variant="outline" onClick={() => window.location.reload()}>Retry 3D view</Button>}</div></div>}
      {ready && props.selection && <PartCallout name={partLabel(props.selection.name)} number={props.calloutNumber} anchor={selectionAnchor} />}
      {reviewing && ready && <span className="stage-hint"><span className="desktop-view-hint">Drag to turn · Scroll to zoom</span><span className="touch-view-hint">Drag to turn · Pinch to zoom</span></span>}
      {ready && <div className="viewer-tools" aria-label="Model controls">
        <Tooltip><TooltipTrigger asChild><button aria-label="Zoom in" onClick={() => controllerRef.current?.zoom(0.8)}><Plus size={18} /></button></TooltipTrigger><TooltipContent>Zoom in</TooltipContent></Tooltip>
        <Tooltip><TooltipTrigger asChild><button aria-label="Zoom out" onClick={() => controllerRef.current?.zoom(1.25)}><Minus size={18} /></button></TooltipTrigger><TooltipContent>Zoom out</TooltipContent></Tooltip>
        <span className="tool-divider" />
        <Tooltip><TooltipTrigger asChild><button className="reset-view" aria-label="Reset view" onClick={() => controllerRef.current?.reset(true)}><RotateCcw size={17} /><span>Reset view</span></button></TooltipTrigger><TooltipContent>Show the whole robot (R)</TooltipContent></Tooltip>
        {options && <><button title="Focus selected component" aria-label="Focus selected component" disabled={!props.selection}
          onClick={() => controllerRef.current?.focusSelection()}><Focus size={18} /></button>
        <button title="Fullscreen viewer" aria-label="Fullscreen viewer" disabled={!document.fullscreenEnabled} onClick={async () => {
          try {
            if (document.fullscreenElement) await document.exitFullscreen(); else await container.current?.requestFullscreen();
          } catch {
            props.onNotice('The browser could not open fullscreen. You can continue using the embedded viewer.');
          }
        }}><Maximize2 size={17} /></button></>}
      </div>}
    </div>
    {ready && props.selection && <div className="part-selection-bar">
      <div className="selection-chip"><span className="chip-icon"><Crosshair aria-hidden="true" /></span><span className="selected-part-name" title={partLabel(props.selection.name)}><small>{props.selectionCaption ?? 'Highlighted part'}</small><strong>{partLabel(props.selection.name)}</strong></span>
        <Tooltip><TooltipTrigger asChild><button aria-label="Clear component selection" onClick={() => controllerRef.current?.clearSelection()}><X size={16} /></button></TooltipTrigger><TooltipContent>Clear selection (Esc)</TooltipContent></Tooltip>
      </div>
      <ToggleGroup className="part-view-switch" spacing={1} type="single" value={props.inspection.isolated ? 'part' : 'robot'} aria-label="Show robot or selected part" onValueChange={value => {
        if (value === 'part') controllerRef.current?.isolateSelection({ focus: true });
        if (value === 'robot') controllerRef.current?.showAll();
      }}>
        <ToggleGroupItem value="robot"><Box size={15} />Whole robot</ToggleGroupItem>
        <ToggleGroupItem value="part"><Scan size={15} />Part only</ToggleGroupItem>
      </ToggleGroup>
    </div>}
    {options && <div className="inspection-toolbar" aria-label="Part inspection controls">
      <button className="text-button" disabled={!ready || !props.selection} aria-pressed={props.inspection.isolated}
        onClick={() => controllerRef.current?.isolateSelection()}><Scan size={14} />Isolate selection</button>
      <button className="text-button" disabled={!ready || !props.selection} onClick={() => controllerRef.current?.hideSelection()}><EyeOff size={14} />Hide selection</button>
      <button className="text-button" disabled={!ready || !props.inspection.isolated && !props.inspection.hiddenMeshes} onClick={() => controllerRef.current?.showAll()}><Eye size={14} />Show all</button>
      <label>Render quality<select aria-label="Render quality" value={props.inspection.quality}
        onChange={event => controllerRef.current?.setRenderQuality(event.target.value === 'detail' ? 'detail' : 'balanced')}>
        <option value="balanced">Balanced</option><option value="detail">Detail</option></select></label>
    </div>}
    {(!reviewing || options) && <div className="viewer-footer"><span className="desktop-view-hint"><MousePointer2 size={14} /> Drag to turn <span className="hint-separator">/</span> Scroll to zoom{!reviewing && <> <span className="hint-separator">/</span> Click to inspect</>}</span><span className="touch-view-hint">Drag to turn · Pinch to zoom</span>
      <div className="legend"><span><i className="cyan" />Selected</span><span><i className="amber" />Warning</span><span><i className="red" />Critical</span></div></div>}
    {options && ready && <div className="render-stats" aria-label="Rendering statistics"><span>Original CAD geometry</span><span>{props.stats
      ? `${props.stats.fps} render FPS · ${props.stats.calls.toLocaleString()} draws · ${(props.stats.triangles / 1e6).toFixed(2)}M triangles`
      : 'Measuring render loop...'}</span></div>}
    {options && props.modelState.kind === 'ready' && props.modelState.unmapped.length > 0 && <div className="mapping-warning"><Layers size={15} />
      {props.modelState.unmapped.length} logical components are unmapped. Select CAD parts and assign them in Team component setup below.</div>}
  </section></TooltipProvider>;
}
