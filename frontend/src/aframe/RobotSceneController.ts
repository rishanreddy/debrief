import type { Entity, Scene } from 'aframe';
import type { Mesh, Object3D } from 'three';
import { z } from 'zod';
import { componentSeverity, type DemoScenario, type SceneReport } from '../types/diagnostics';
import { componentMapSchema, modelCatalogSchema, type ComponentMap, type ConnectionState, type ModelKind,
  type ModelState, type NodeInfo, type SelectedObject, type XRState, type InspectionState, type RenderStats, type SelectionAnchor } from '../types/viewer';
import { cadName, indexHierarchy, resolveMapping } from './mapping';
import { mappingStorageKey, readMappingPreference, scopeComponentMap } from './mappingPreferences';
import { DesktopOrbit } from './DesktopOrbit';
import { MaterialHighlights, STATE_COLORS } from './highlighting';
import { createPlaceholder } from './placeholder';
import { registerInteractions } from './register';
import { VRDiagnosticPanel } from './VRDiagnosticPanel';
import { THREE, disposeObject, entity, listen } from './runtime';
import { cadMetadataPlugin, cadOwner } from './cad/metadata';
import { PartRenderer, type VisualState } from './cad/PartRenderer';
import { InspectionVisibility } from './inspection';
import { ModelManipulator } from './vr/ModelManipulator';
import { SelectionHighlight, meshBounds } from './SelectionHighlight';
import { FrameSampler } from './questCheck';
import { contextMargin, exceedsQuestBudget, nearbyItems, type Bounds } from './nearby';
import type { QuestCheckInput } from '../types/headset';
import type { ViewInfo } from './VRDiagnosticPanel';
import type { ModelSource, VRLibrary, VRWorkspaceStatus } from '../types/vr';

interface SceneCallbacks {
  onModelState: (state: ModelState) => void;
  onHierarchy: (nodes: NodeInfo[], map: ComponentMap) => void;
  onSelection: (selection: SelectedObject | null) => void;
  onXRState: (state: XRState) => void;
  onNotice: (notice: string | null) => void;
  onScenario: (id: string) => void;
  onClearFaults: () => void;
  onFault: (id: string) => void;
  onInspection: (state: InspectionState) => void;
  onPerformance: (stats: RenderStats) => void;
  onSelectionAnchor: (point: SelectionAnchor) => void;
  onQuestCheck: (check: QuestCheckInput) => Promise<void>;
  onReport: (id: string) => void;
  onPractice: () => void;
  onRefreshReports: () => void;
  onRetryWorkspace: () => void;
}
const PREFERRED_HZ = 72;
const pickedSchema = z.object({ object: z.instanceof(THREE.Object3D) });
const actionSchema = z.object({ action: z.string() });
const performanceSchema = z.object({ fps: z.number(), calls: z.number(), triangles: z.number(), immersive: z.boolean() });
const frameSchema = z.object({ delta: z.number().finite().nonnegative() });
let cadLoadSequence = 0;

export class RobotSceneController {
  readonly scene: Scene;
  private readonly abort = new AbortController();
  private readonly robotAnchor: Entity;
  private readonly workspace: Entity;
  private readonly floor: Entity;
  private stageTone: 'light' | 'dark' = 'dark';
  private readonly fit: Entity;
  private readonly camera: Entity;
  private readonly vrPanel: VRDiagnosticPanel;
  private readonly manipulator: ModelManipulator;
  private modelEntity: Entity;
  private root: Object3D | null = null;
  private orbit: DesktopOrbit | null = null;
  private map: ComponentMap | null = null;
  private configuredMap: ComponentMap | null = null;
  private modelUrl = '';
  private mappingKey: string | null = null;
  private hierarchyKey = '';
  private paths = new Map<Object3D, string>();
  private meshes: Mesh[] = [];
  private owners = new Map<Object3D, Object3D>();
  private partRenderer: PartRenderer | null = null;
  private readonly visibility = new InspectionVisibility();
  private quality: InspectionState['quality'] = 'balanced';
  private mappedMeshes = new Map<string, Mesh[]>();
  private memberships = new Map<Object3D, string[]>();
  private readonly highlights = new MaterialHighlights();
  private readonly selectionHighlight = new SelectionHighlight(THREE, STATE_COLORS.selected);
  private readonly selectionCenter = new THREE.Vector3();
  private readonly projectedCenter = new THREE.Vector3();
  private readonly selectionBounds = new THREE.Box3();
  private readonly projectedCorner = new THREE.Vector3();
  private readonly projection = new THREE.Matrix4();
  private hasSelectionCenter = false;
  private selection: SelectedObject | null = null;
  private selectedMeshes: Mesh[] = [];
  private report: SceneReport | null = null;
  private scenarios: DemoScenario[] = [];
  private connection: ConnectionState = 'connecting';
  private busy = true;
  private diagnosticsKey = '';
  private modelCenter = new THREE.Vector3(0, 0.85, -2.25);
  private modelRadius = 1.5;
  private modelKind: ModelKind = 'cad';
  private loadEpoch = 0;
  private destroyed = false;
  private xrAvailable = false;
  private readonly resizeObserver: ResizeObserver;
  private viewMode: 'nearby' | 'whole' = 'whole';
  private modelTriangles = 0;
  private heavyModel = false;
  private wholeBounds: Bounds | null = null;
  private nearbyShown = 0;
  private modelBounds = new Map<Mesh, Bounds>();
  private sampler: FrameSampler | null = null;
  private measurementReportId: string | null = null;
  private refreshHz: number | null = null;
  private lastStats: RenderStats | null = null;
  private loadStarted = 0;
  private loadSeconds: number | null = null;
  private sourceEpoch = 0;
  private workspaceReady = true;

  constructor(host: HTMLDivElement, private callbacks: SceneCallbacks, private source?: ModelSource) {
    registerInteractions();
    this.scene = document.createElement('a-scene');
    this.scene.setAttribute('embedded', '');
    this.scene.setAttribute('xr-mode-ui', 'enabled: false');
    this.scene.setAttribute('device-orientation-permission-ui', 'enabled: false');
    this.scene.setAttribute('loading-screen', 'enabled: false');
    // The canvas is clear on a computer, so the page's stage colour shows through in either theme.
    this.scene.setAttribute('renderer', 'alpha: true; antialias: true; colorManagement: true; precision: medium; highRefreshRate: false; foveationLevel: 1; maxCanvasWidth: 2048; maxCanvasHeight: 2048');
    this.scene.setAttribute('webxr', 'referenceSpaceType: local-floor; optionalFeatures: bounded-floor');
    this.scene.setAttribute('gltf-model', 'dracoDecoderPath: /vendor/draco/; basisTranscoderPath: /vendor/basis/; meshoptDecoderPath: /vendor/meshopt/meshopt_decoder.js');
    this.scene.setAttribute('keyboard-shortcuts', 'enterVR: false');
    this.scene.setAttribute('inspector', 'url: ');
    entity({ light: 'type: ambient; intensity: 1.5; color: #b9cfeb' }, this.scene);
    entity({ light: 'type: directional; intensity: 2.3; color: #fff1da', position: '2 5 3' }, this.scene);
    entity({ light: 'type: directional; intensity: 1.1; color: #8dc7e5', position: '-4 2 -4' }, this.scene);
    this.workspace = entity({}, this.scene);
    this.floor = entity({ geometry: 'primitive: cylinder; radius: 1.38; height: 0.045; segmentsRadial: 64',
      material: 'roughness: 0.85; metalness: 0.1', position: '0 0.025 -2.25' }, this.scene);
    this.applyStageTone();
    const rig = entity({ id: 'camera-rig' }, this.scene);
    this.camera = entity({ camera: 'near: 0.02; far: 80; fov: 45',
      'look-controls': 'enabled: false; mouseEnabled: false; touchEnabled: false; magicWindowTrackingEnabled: false',
      'wasd-controls': 'enabled: false' }, rig);
    for (const hand of ['left', 'right']) {
      // A-Frame would fetch controller models from its public CDN. The headset may be offline, and a
      // page showing private robot data should not call out, so a small local marker stands in.
      const pointer = entity({ id: `${hand}-controller`, 'laser-controls': `hand: ${hand}; model: false`,
        raycaster: 'objects: .robot-interactable, .vr-interactable; enabled: false; far: 10; interval: 30; showLine: true; lineColor: #7aa2ff',
      }, rig);
      entity({ geometry: 'primitive: cylinder; radius: 0.014; height: 0.1', rotation: '90 0 0', position: '0 0 0.04',
        material: 'color: #dce8f2; shader: flat' }, pointer);
    }
    this.robotAnchor = entity({ id: 'robot-anchor', position: '0 0.06 -2.25', 'robo-frame-meter': '' }, this.scene);
    const left = rig.querySelector<Entity>('#left-controller');
    const right = rig.querySelector<Entity>('#right-controller');
    if (!left || !right) throw new Error('VR controllers were not initialized');
    this.manipulator = new ModelManipulator(THREE, this.robotAnchor.object3D, left.object3D, right.object3D,
      () => this.scene.is('vr-mode') && this.root !== null);
    for (const [hand, controller] of [['left', left], ['right', right]] satisfies ['left' | 'right', Entity][]) {
      listen(controller, 'gripdown', () => this.manipulator.grip(hand, true), { signal: this.abort.signal });
      listen(controller, 'gripup', () => { this.manipulator.grip(hand, false); this.drawHighlights(); }, { signal: this.abort.signal });
      listen(controller, 'controllerdisconnected', () => this.manipulator.grip(hand, false), { signal: this.abort.signal });
    }
    listen(left, 'ybuttondown', () => { if (this.scene.is('vr-mode')) this.reset(); }, { signal: this.abort.signal });
    listen(right, 'bbuttondown', () => { if (this.scene.is('vr-mode')) this.showAll(); }, { signal: this.abort.signal });
    listen(right, 'abuttondown', () => { if (this.scene.is('vr-mode') && this.scene.camera) this.vrPanel.recenter(this.scene.camera); }, { signal: this.abort.signal });
    this.fit = entity({}, this.robotAnchor);
    this.modelEntity = entity({ class: 'robot-interactable', 'robo-mesh-selection': '' }, this.fit);
    this.robotAnchor.object3D.add(this.selectionHighlight.group);
    this.vrPanel = new VRDiagnosticPanel(this.scene);
    const signal = this.abort.signal;
    listen(this.scene, 'robo-frame', event => {
      if (!(event instanceof CustomEvent)) return;
      const result = frameSchema.safeParse(event.detail);
      if (!result.success) return;
      this.orbit?.update(result.data.delta);
      this.manipulator.tick(); this.selectionHighlight.update(); this.publishSelectionAnchor();
      if (this.sampler && !this.sampler.push(result.data.delta * 1000)) this.finishCheck();
    }, { signal });
    listen(this.scene, 'robo-mesh-picked', event => {
      if (!(event instanceof CustomEvent)) return;
      const result = pickedSchema.safeParse(event.detail);
      if (result.success) this.selectObject(result.data.object);
    }, { signal });
    listen(this.scene, 'robo-action', event => {
      if (!(event instanceof CustomEvent)) return;
      const result = actionSchema.safeParse(event.detail);
      if (result.success) this.handleAction(result.data.action);
    }, { signal });
    listen(this.scene, 'robo-performance', event => {
      if (!(event instanceof CustomEvent)) return;
      const result = performanceSchema.safeParse(event.detail);
      if (result.success) {
        this.lastStats = result.data;
        this.callbacks.onPerformance(result.data);
        this.vrPanel.setPerformance(result.data);
        if (this.sampler) this.vrPanel.setCheck(`Headset check: ${Math.min(60, Math.floor(this.sampler.recordedSeconds))} of 60 s. Keep looking at the robot.`);
      }
    }, { signal });
    listen(this.scene, 'enter-vr', () => {
      this.orbit?.update(0);
      this.callbacks.onSelectionAnchor(null);
      // local-floor already supplies physical headset height through the XR pose.
      this.camera.object3D.position.set(0, 0, 0);
      this.camera.object3D.rotation.set(0, 0, 0);
      this.camera.object3D.updateMatrix();
      this.camera.setAttribute('look-controls', 'enabled', true);
      this.setControllerRaycasting(true);
      this.startImmersive();
      // A headset needs a solid world around the robot.
      this.scene.setAttribute('background', 'color: #0e0e10');
      this.applyStageTone(true);
      this.vrPanel.show(true); this.callbacks.onXRState({ kind: 'immersive' });
    }, { signal });
    listen(this.scene, 'exit-vr', () => {
      this.finishCheck();
      this.manipulator.cancel();
      this.camera.setAttribute('look-controls', 'enabled', false);
      this.setControllerRaycasting(false);
      this.vrPanel.show(false);
      this.scene.removeAttribute('background');
      this.applyStageTone();
      queueMicrotask(() => {
        if (this.destroyed) return;
        this.camera.object3D.matrixAutoUpdate = true;
        this.orbit?.reset(this.modelCenter, { radius: this.modelRadius });
      });
      this.callbacks.onXRState(this.xrAvailable ? { kind: 'available' }
        : { kind: 'unavailable', reason: 'Immersive VR is unavailable in this browser.' });
      this.drawHighlights();
    }, { signal });
    listen(this.scene, 'render-target-loaded', () => this.setupCanvas(), { signal });
    host.append(this.scene);
    this.resizeObserver = new ResizeObserver(() => {
      const resize: unknown = Reflect.get(this.scene, 'resize');
      if (typeof resize === 'function') resize.call(this.scene);
      this.applyRenderQuality();
    });
    this.resizeObserver.observe(host);
    void this.initialize();
    void this.detectXR();
  }

  private setupCanvas(): void {
    if (this.orbit || this.destroyed) return;
    this.orbit = new DesktopOrbit(this.camera, this.scene.canvas,
      () => !this.scene.is('vr-mode'), (x, y) => this.pick(x, y));
    this.orbit.reset(this.modelCenter, { radius: this.modelRadius });
    this.applyRenderQuality();
    this.scene.canvas.setAttribute('aria-label', 'Interactive robot. Drag to rotate, scroll to zoom, click a part to inspect.');
    this.scene.canvas.setAttribute('tabindex', '0');
    this.scene.canvas.addEventListener('keydown', event => {
      if (event.key === 'Escape') this.clearSelection();
      if (event.key === 'r' || event.key === 'R') this.reset(true);
      if (event.key === '+' || event.key === '=') this.zoom(0.85);
      if (event.key === '-') this.zoom(1.15);
    }, { signal: this.abort.signal });
    this.scene.canvas.addEventListener('webglcontextlost', () => {
      this.callbacks.onModelState({ kind: 'error', message: 'The graphics context was lost. Reload the page to restore the viewer.' });
    }, { signal: this.abort.signal });
  }

  private setControllerRaycasting(enabled: boolean): void {
    for (const id of ['left-controller', 'right-controller']) {
      const controller = this.scene.querySelector<Entity>(`#${id}`);
      controller?.setAttribute('raycaster', 'enabled', enabled);
    }
  }

  private async initialize(): Promise<void> {
    const epoch = ++this.sourceEpoch;
    try {
      const response = await fetch(this.source?.mappingUrl || import.meta.env.VITE_COMPONENT_MAP_URL || '/models/component-map.json',
        { signal: this.abort.signal, cache: 'no-cache' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data: unknown = await response.json();
      if (this.destroyed || epoch !== this.sourceEpoch) return;
      this.configuredMap = componentMapSchema.parse(data);
      this.map = this.configuredMap;
      if (this.destroyed) return;
      const mode: string = this.source ? 'cad' : import.meta.env.VITE_MODEL_MODE || 'auto';
      if (!['auto', 'cad', 'placeholder'].includes(mode)) throw new Error('VITE_MODEL_MODE must be auto, cad, or placeholder');
      await this.loadModel(mode === 'placeholder' ? 'placeholder' : 'cad', mode === 'auto');
    } catch (error) {
      if (!this.destroyed && epoch === this.sourceEpoch) this.callbacks.onModelState({ kind: 'error',
        message: `Could not initialize model or component map. ${error instanceof Error ? error.message : 'Check asset paths.'}` });
    }
  }

  /** Replace the original CAD without destroying the renderer or ending the XR session. */
  /** Match the floor and grid to the page: drawing stock in light mode, a dark bench otherwise. */
  setStageTone(tone: 'light' | 'dark'): void {
    this.stageTone = tone;
    if (!this.scene.is('vr-mode')) this.applyStageTone();
  }

  private applyStageTone(immersive = false): void {
    const dark = immersive || this.stageTone === 'dark';
    const grid = new THREE.GridHelper(12, 24, dark ? '#24242a' : '#d4d4d8', dark ? '#18181c' : '#ececef');
    grid.position.set(0, 0, -2.25);
    const previous = this.workspace.getObject3D('grid') as InstanceType<typeof THREE.GridHelper> | undefined;
    this.workspace.setObject3D('grid', grid);
    previous?.dispose();
    this.floor.setAttribute('material', 'color', dark ? '#121214' : '#fbfbfc');
  }

  setSource(source: ModelSource | undefined): void {
    if (this.source?.modelUrl === source?.modelUrl && this.source?.mappingUrl === source?.mappingUrl) return;
    this.finishCheck();
    this.manipulator.cancel();
    ++this.loadEpoch;
    this.source = source;
    this.configuredMap = null;
    this.map = null;
    this.releaseModel();
    this.callbacks.onModelState({ kind: 'loading', message: 'Opening this report\'s original robot model...' });
    void this.initialize();
  }

  setLibrary(library: VRLibrary | undefined): void { this.vrPanel.setLibrary(library); }
  setWorkspaceStatus(status: VRWorkspaceStatus | undefined): void {
    const ready = status === undefined || status.kind === 'ready';
    const wasReady = this.workspaceReady;
    if (!ready && wasReady) this.finishCheck();
    this.workspaceReady = ready;
    this.robotAnchor.setAttribute('visible', ready);
    this.vrPanel.setWorkspaceStatus(status ?? { kind: 'ready' });
    if (ready && !wasReady && this.scene.is('vr-mode')) this.startImmersive();
  }

  /** Save the current report's measurement before React changes the report identity. */
  prepareReportChange(): void {
    this.finishCheck();
    this.vrPanel.setTab('fault');
    this.vrPanel.focusFinding(null);
    this.clearSelection();
    this.setDiagnostics(null, [], 'connecting', true);
  }

  private releaseModel(): void {
    this.highlights.dispose(); this.selectionHighlight.clear(); this.hasSelectionCenter = false;
    this.partRenderer?.dispose(); this.partRenderer = null; this.owners.clear(); this.visibility.showAll();
    if (this.root) disposeObject(this.root);
    this.root = null; this.paths.clear(); this.meshes = []; this.mappedMeshes.clear(); this.memberships.clear();
    this.modelBounds.clear(); this.wholeBounds = null; this.modelTriangles = 0; this.heavyModel = false; this.viewMode = 'whole';
    this.mappingKey = null;
    this.clearSelection();
    this.modelEntity.remove();
    this.modelEntity = entity({ class: 'robot-interactable', 'robo-mesh-selection': '' }, this.fit);
    this.fit.object3D.position.set(0, 0, 0); this.fit.object3D.scale.setScalar(1);
    this.callbacks.onHierarchy([], this.map ?? { version: 1, model_rotation_degrees: [0, 0, 0], components: [] });
  }

  async loadModel(kind: ModelKind, allowFallback = false): Promise<void> {
    if (!this.configuredMap) { await this.initialize(); return; }
    if (kind === 'placeholder') { this.callbacks.onNotice(null); this.loadPlaceholder(); return; }
    this.callbacks.onNotice(null);
    const epoch = ++this.loadEpoch;
    this.map = this.configuredMap;
    this.releaseModel(); this.modelKind = 'cad';
    this.loadStarted = performance.now(); this.loadSeconds = null;
    this.callbacks.onModelState({ kind: 'loading', message: 'Loading robot CAD and its geometry. Large assemblies may take a moment.' });
    try {
      const configuredUrl: string = this.source?.modelUrl || import.meta.env.VITE_MODEL_URL?.trim() || '';
      let url = configuredUrl;
      if (!url) {
        const response = await fetch('/models/catalog.json', { signal: this.abort.signal, cache: 'no-cache' });
        if (!response.ok) throw new Error(`Model discovery failed (HTTP ${response.status}). Rebuild the frontend or restart Vite.`);
        const data: unknown = await response.json();
        const catalog = modelCatalogSchema.parse(data);
        if (epoch !== this.loadEpoch || this.destroyed) return;
        if (catalog.kind === 'ambiguous') {
          throw new Error(`Found ${catalog.candidates.length} CAD exports. Keep one .gltf or .glb in your robot folder.`);
        }
        if (catalog.kind === 'ready') url = catalog.url;
      }
      let missing = !url;
      if (url && allowFallback) {
        const check = await fetch(url, { method: 'HEAD', signal: this.abort.signal });
        missing = check.status === 404 || Boolean(check.headers.get('content-type')?.includes('text/html'));
      }
      if (epoch !== this.loadEpoch || this.destroyed) return;
      if (missing) {
        const message = 'No CAD model found. Add your original .gltf or .glb in Settings, under Robot, to view your robot.';
        if (!allowFallback) throw new Error(message);
        this.callbacks.onNotice(`${message} Using the practice robot for now.`);
        this.loadPlaceholder(); return;
      }
      this.modelUrl = url;
    } catch (error) {
      if (epoch === this.loadEpoch && !this.destroyed) this.callbacks.onModelState({ kind: 'error',
        message: error instanceof Error ? error.message : 'Could not discover the robot model.' });
      return;
    }
    const element = this.modelEntity;
    const failedAssets: string[] = [];
    let completed = false;
    let receivedModel = false;
    const errorMessage = () => failedAssets.length
      ? `Could not load CAD asset ${failedAssets[0]}. Keep every buffer and texture at its original relative path. Retry CAD or use the demo robot.`
      : `Could not load ${this.modelUrl}. Check the glTF, all relative .bin/texture files, and Draco assets. You can use the demo robot below.`;
    let managerAttached = false;
    const attachManager = () => {
      if (managerAttached) return;
      const component: unknown = element.components['gltf-model'];
      if (typeof component !== 'object' || component === null || !('loader' in component)) return;
      const loader: unknown = component.loader;
      if (typeof loader !== 'object' || loader === null || !('manager' in loader)) return;
      const manager = new THREE.LoadingManager();
      const cacheScope = `debrief-cad-${++cadLoadSequence}`;
      const resources = new Set<string>();
      manager.setURLModifier(value => {
        // A-Frame enables Three's global cache. Give this load its own keys so
        // a disposed bitmap or previous CAD cannot be reused by another load.
        // Fragments do not change the HTTP request or the original CAD bytes.
        const url = new URL(value, document.baseURI);
        url.hash = cacheScope;
        resources.add(url.href);
        return url.href;
      });
      manager.onLoad = () => {
        for (const url of resources) {
          const image: unknown = THREE.Cache.get(`image-bitmap:${url}`);
          if (!receivedModel && typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) image.close();
          for (const prefix of ['file:', 'image:', 'image-bitmap:']) THREE.Cache.remove(`${prefix}${url}`);
        }
        resources.clear();
      };
      const progress = (url: string, loaded: number, total: number) => {
        if (completed || failedAssets.length || epoch !== this.loadEpoch || this.destroyed) return;
        this.callbacks.onModelState({ kind: 'loading', message: url.startsWith('data:')
          ? 'Decoding the original embedded CAD geometry. Large face counts take longer; no simplified model is substituted.'
          : `Loading original CAD resources (${loaded}/${total}). Keeping the original parts and geometry.` });
      };
      manager.onStart = progress; manager.onProgress = progress;
      manager.onError = url => {
        failedAssets.push(url.startsWith('data:') ? 'embedded resource' : url.slice(0, 160));
        if (epoch === this.loadEpoch && !this.destroyed) {
          this.callbacks.onModelState({ kind: 'error', message: errorMessage() });
        }
      };
      loader.manager = manager;
      if ('register' in loader && typeof loader.register === 'function') loader.register(() => cadMetadataPlugin);
      managerAttached = true;
      element.removeEventListener('componentinitialized', attachManager);
    };
    // glTF texture failures can otherwise be silently replaced with blank materials.
    // Give this loader its own manager, without intercepting controller/font loads.
    listen(element, 'componentinitialized', attachManager, { signal: this.abort.signal });
    const onLoaded = () => {
      completed = true;
      element.removeEventListener('model-error', onError);
      const root = element.getObject3D('mesh');
      receivedModel = Boolean(root);
      if (epoch !== this.loadEpoch || this.destroyed) { if (root) disposeObject(root); return; }
      if (!root) { onError(); return; }
      if (failedAssets.length) {
        this.root = root;
        this.callbacks.onModelState({ kind: 'error', message: errorMessage() }); return;
      }
      this.finishModel(root, 'cad');
    };
    const onError = () => {
      completed = true;
      element.removeEventListener('model-loaded', onLoaded);
      if (epoch !== this.loadEpoch || this.destroyed) return;
      this.callbacks.onModelState({ kind: 'error', message: errorMessage() });
    };
    listen(element, 'model-loaded', onLoaded, { once: true });
    listen(element, 'model-error', onError, { once: true });
    element.setAttribute('gltf-model', `url(${this.modelUrl})`);
    attachManager();
  }

  private loadPlaceholder(): void {
    ++this.loadEpoch; this.releaseModel();
    this.map = this.configuredMap ? { ...this.configuredMap, cad_hierarchy_key: 'robodiag.placeholder.v1' } : null;
    const root = createPlaceholder();
    this.modelEntity.setObject3D('mesh', root);
    this.finishModel(root, 'placeholder');
  }

  private finishModel(root: Object3D, kind: ModelKind): void {
    if (!this.map) return;
    this.root = root; this.modelKind = kind;
    if (kind === 'cad' && this.loadStarted) this.loadSeconds = Math.round((performance.now() - this.loadStarted) / 100) / 10;
    this.paths = indexHierarchy(root);
    this.meshes = [...this.paths.keys()].filter((object): object is Mesh => object instanceof THREE.Mesh);
    this.owners = new Map(this.meshes.map(mesh => [mesh, cadOwner(mesh)]));
    this.modelTriangles = this.countTriangles(); this.modelBounds.clear(); this.wholeBounds = null; this.viewMode = 'whole';
    if (kind === 'cad') {
      const stablePaths = [...this.paths].filter(([object]) => object.userData.roboCADPrimitive !== true).map(([, path]) => path);
      this.hierarchyKey = mappingStorageKey('', stablePaths);
      this.map = scopeComponentMap(this.map, this.hierarchyKey);
      this.mappingKey = mappingStorageKey(this.modelUrl, stablePaths);
      try { this.map = readMappingPreference(localStorage.getItem(this.mappingKey)) ?? this.map; }
      catch { /* The viewer also works when browser storage is unavailable. */ }
      this.map = { ...this.map, cad_hierarchy_key: this.hierarchyKey };
    }
    if (!this.normalizeOriginalModel()) return;
    this.scene.object3D.updateMatrixWorld(true);
    // Animated/skinned or incompatible geometry keeps the original render path.
    this.partRenderer = new PartRenderer(THREE, this.meshes, this.owners,
      kind === 'cad' && !root.animations.length && import.meta.env.VITE_CAD_BATCHING !== 'false');
    for (const proxy of this.partRenderer.proxies()) Reflect.set(proxy, 'el', this.modelEntity);
    this.heavyModel = kind === 'cad' && exceedsQuestBudget(this.modelTriangles, this.partRenderer.fullDrawCalls);
    // A-Frame and desktop rays share the cached visible render targets. Returning
    // false tells Three r184 not to recurse through tens of thousands of CAD faces.
    root.raycast = (ray, hits) => {
      ray.intersectObjects(this.partRenderer?.pickTargets() ?? [], false, hits); return false;
    };
    this.reset(); this.refreshMapping();
    if (this.scene.is('vr-mode')) this.startImmersive();
  }

  private normalizeOriginalModel(): boolean {
    if (!this.map) return false;
    this.fit.object3D.position.set(0, 0, 0); this.fit.object3D.scale.setScalar(1);
    this.robotAnchor.object3D.position.set(0, 0.06, -2.25);
    this.robotAnchor.object3D.rotation.set(0, 0, 0); this.robotAnchor.object3D.scale.setScalar(1);
    const [x, y, z] = this.map.model_rotation_degrees;
    this.modelEntity.object3D.rotation.set(
      THREE.MathUtils.degToRad(this.modelKind === 'cad' ? x : 0),
      THREE.MathUtils.degToRad(this.modelKind === 'cad' ? y : 0),
      THREE.MathUtils.degToRad(this.modelKind === 'cad' ? z : 0),
    );
    this.scene.object3D.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.modelEntity.object3D)
      .applyMatrix4(this.robotAnchor.object3D.matrixWorld.clone().invert());
    const size = box.getSize(new THREE.Vector3());
    const largest = Math.max(size.x, size.y, size.z);
    if (!Number.isFinite(largest) || largest <= 0) {
      this.callbacks.onModelState({ kind: 'error', message: 'The CAD file has no usable geometry.' }); return false;
    }
    const scale = 2.1 / largest;
    const center = box.getCenter(new THREE.Vector3());
    this.fit.object3D.scale.setScalar(scale);
    this.fit.object3D.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
    this.modelCenter.set(0, size.y * scale / 2 + 0.06, -2.25);
    // A robot is boxy, so the corners of its bounding box are farther out than the robot is.
    this.modelRadius = Math.max(size.length() * scale / 2 * 0.8, 0.3);
    return true;
  }

  private refreshMapping(): void {
    if (!this.map) return;
    const resolved = resolveMapping(this.map, this.modelKind, this.paths);
    this.memberships = resolved.memberships;
    this.mappedMeshes = new Map([...resolved.components].map(([id, objects]) => [id,
      objects.filter((object): object is Mesh => object instanceof THREE.Mesh)]));
    const nodes: NodeInfo[] = [...this.paths].filter(([object]) => object.userData.roboCADPrimitive !== true)
      .map(([object, path]) => ({
      path, name: cadName(object), depth: path.split('/').length - 1,
      sourceNodeId: typeof object.userData.roboCADNodeId === 'number' ? object.userData.roboCADNodeId : undefined,
      isMesh: this.partRenderer?.parts.has(object) ?? object instanceof THREE.Mesh, componentIds: this.memberships.get(object) ?? [],
    }));
    this.drawHighlights(); this.refreshPanel();
    this.callbacks.onHierarchy(nodes, this.map);
    this.callbacks.onModelState({ kind: 'ready', modelKind: this.modelKind, meshes: this.meshes.length,
      parts: this.partRenderer?.parts.size ?? this.meshes.length, renderMeshes: this.partRenderer?.renderMeshes ?? this.meshes.length,
      nodes: nodes.length, unmapped: this.map.components.filter(component => !this.mappedMeshes.get(component.id)?.length).map(component => component.id) });
  }

  setComponentMap(map: ComponentMap, { persist = true }: { persist?: boolean } = {}): void {
    if (!this.root || this.modelKind === 'cad' && !this.mappingKey) return;
    map = { ...map, cad_hierarchy_key: this.modelKind === 'cad' ? this.hierarchyKey : 'robodiag.placeholder.v1' };
    const orientationChanged = this.map?.model_rotation_degrees.some((value, index) => value !== map.model_rotation_degrees[index]);
    this.map = map;
    if (orientationChanged) { this.normalizeOriginalModel(); this.reset(); }
    try { if (persist && this.modelKind === 'cad' && this.mappingKey) localStorage.setItem(this.mappingKey, JSON.stringify(map)); }
    catch { this.callbacks.onNotice('Mapping applied for this session. Browser storage is unavailable; download the mapping to keep it.'); }
    const selectedPath = this.selection?.path;
    this.selection = null; this.selectedMeshes = [];
    this.refreshMapping();
    if (selectedPath) this.selectNode(selectedPath); else this.callbacks.onSelection(null);
  }

  restoreConfiguredMap(): void {
    if (!this.configuredMap || this.modelKind !== 'cad') return;
    if (this.mappingKey) {
      try { localStorage.removeItem(this.mappingKey); }
      catch { this.callbacks.onNotice('Browser storage is unavailable.'); }
    }
    const configured = scopeComponentMap(this.configuredMap, this.hierarchyKey);
    const orientationChanged = this.map?.model_rotation_degrees.some((value, index) => value !== configured.model_rotation_degrees[index]);
    this.map = configured;
    if (orientationChanged) { this.normalizeOriginalModel(); this.reset(); }
    this.clearSelection(); this.refreshMapping();
  }

  private pick(x: number, y: number): void {
    if (!this.root || !this.scene.camera) return;
    const bounds = this.scene.canvas.getBoundingClientRect();
    const mouse = new THREE.Vector2((x - bounds.left) / bounds.width * 2 - 1, -(y - bounds.top) / bounds.height * 2 + 1);
    const ray = new THREE.Raycaster(); ray.setFromCamera(mouse, this.scene.camera);
    const hit = ray.intersectObjects(this.partRenderer?.pickTargets() ?? [], false)[0];
    if (hit) this.selectObject(hit.object); else this.clearSelection();
  }

  /** Shows this finding in the VR panel, whether or not it has a part on the robot. */
  showFinding(id: string | null): void { this.vrPanel.focusFinding(id); this.refreshPanel(); }

  private selectObject(object: Object3D): void {
    this.vrPanel.focusFinding(null);
    object = this.partRenderer?.sourceObject(object) ?? object;
    object = this.owners.get(object) ?? object;
    const path = this.paths.get(object);
    if (!path) return;
    const ids = this.memberships.get(object) ?? [];
    const scored = ids.map(id => ({ id, depth: Math.max(...(this.map?.components.find(component => component.id === id)?.[this.modelKind === 'cad' ? 'cad_paths' : 'placeholder_paths'] ?? [])
      .filter(target => path === target || path.startsWith(`${target}/`)).map(target => target.length), 0) }));
    const componentId = scored.sort((a, b) => b.depth - a.depth)[0]?.id ?? null;
    this.selectedMeshes = componentId ? this.mappedMeshes.get(componentId) ?? []
      : this.meshes.filter(mesh => this.paths.get(mesh)?.startsWith(`${path}/`) || mesh === object);
    this.selection = { name: cadName(object), path, componentId, meshCount: this.selectedMeshes.length };
    this.revealSelected();
    this.callbacks.onSelection(this.selection); this.drawHighlights(); this.refreshPanel();
  }

  selectComponent(id: string, focus = false): void {
    const meshes = this.mappedMeshes.get(id) ?? [];
    const first = meshes[0];
    if (!first) { this.clearSelection(); this.callbacks.onNotice(`No CAD meshes are mapped to ${id}. Select a CAD node, then assign it in Team component setup below.`); return; }
    // Explicit logical selection wins even when an assembly has nested component mappings.
    this.selectedMeshes = meshes;
    this.selection = { name: this.map?.components.find(component => component.id === id)?.name ?? id,
      path: this.paths.get(this.owners.get(first) ?? first) ?? '', componentId: id, meshCount: meshes.length };
    this.revealSelected();
    this.callbacks.onSelection(this.selection); this.drawHighlights(); this.refreshPanel();
    if (focus) this.focusSelection();
  }

  selectNode(path: string): void {
    const object = [...this.paths].find(([, candidate]) => candidate === path)?.[0];
    if (object) this.selectObject(object);
  }
  clearSelection({ restoreView = true }: { restoreView?: boolean } = {}): void {
    if (restoreView && this.visibility.isolated) { this.visibility.showAll(); this.orbit?.restoreContext(); this.publishInspection(); }
    this.selection = null; this.selectedMeshes = []; this.callbacks.onSelection(null);
    this.drawHighlights(); this.refreshPanel();
  }
  focusSelection(): void {
    if (!this.selectedMeshes.length || this.scene.is('vr-mode')) return;
    const box = this.meshBounds(this.selectedMeshes);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3()).length();
    // The whole robot is about 2 units across. Keep enough of it in view to show where the part is.
    this.orbit?.focus(center, Math.max(size * 4, 1.6));
  }
  /** Frame the whole robot again. The view glides there when a person asked for it. */
  reset(animate = false): void {
    this.manipulator.cancel();
    this.visibility.showAll(); this.publishInspection();
    this.robotAnchor.object3D.position.set(0, 0.06, -2.25);
    this.robotAnchor.object3D.rotation.set(0, 0, 0); this.robotAnchor.object3D.scale.setScalar(1);
    this.orbit?.reset(this.modelCenter, { radius: this.modelRadius, animate }); this.drawHighlights();
  }
  view(view: 'front' | 'top' | 'perspective'): void { this.orbit?.view(view); }
  zoom(factor: number): void { this.orbit?.zoom(factor); }

  isolateSelection({ focus = false }: { focus?: boolean } = {}): void {
    this.visibility.isolate(this.selectedMeshes);
    if (focus && !this.scene.is('vr-mode')) this.orbit?.inspect(this.meshBounds(this.selectedMeshes));
    this.drawHighlights(); this.publishInspection();
  }
  hideSelection(): void { this.visibility.hide(this.selectedMeshes); this.clearSelection({ restoreView: false }); this.publishInspection(); }
  showAll(): void { this.visibility.showAll(); this.orbit?.restoreContext(); this.drawHighlights(); this.publishInspection(); }
  setRenderQuality(quality: InspectionState['quality']): void { this.quality = quality; this.applyRenderQuality(); this.publishInspection(); }
  private applyRenderQuality(): void {
    this.scene.renderer?.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.quality === 'balanced' ? 1.25 : 2));
    // renderer is a scene system, not an entity component. A three-argument
    // setAttribute would replace the entire system attribute with a field name.
    this.scene.renderer?.xr.setFoveation(this.quality === 'balanced' ? 1 : 0);
  }
  private revealSelected(): void {
    for (const mesh of this.selectedMeshes) this.visibility.hidden.delete(mesh);
    if (this.visibility.isolated) {
      this.visibility.isolate(this.selectedMeshes);
      if (this.orbit?.inspectingPart && !this.scene.is('vr-mode')) this.orbit.inspect(this.meshBounds(this.selectedMeshes));
    }
    this.publishInspection();
  }
  private publishInspection(): void {
    const state = { isolated: this.visibility.isolated !== null, hiddenMeshes: this.visibility.hidden.size, quality: this.quality };
    this.callbacks.onInspection(state); this.vrPanel.setInspection(state);
  }

  setDiagnostics(report: SceneReport | null, scenarios: DemoScenario[], connection: ConnectionState, busy: boolean): void {
    const key = JSON.stringify([report, scenarios, connection, busy]);
    if (key === this.diagnosticsKey) return;
    this.diagnosticsKey = key;
    const changedReport = this.report?.id !== report?.id;
    if (changedReport) this.finishCheck();
    this.report = report; this.scenarios = scenarios; this.connection = connection; this.busy = busy;
    this.drawHighlights(); this.refreshPanel();
    if (changedReport && report && this.root && this.scene.is('vr-mode')) this.startImmersive();
  }
  private meshBounds(meshes: Mesh[]) {
    return meshBounds(THREE, meshes);
  }
  private publishSelectionAnchor(): void {
    const camera = this.scene.camera;
    const canvas = this.scene.canvas;
    if (!camera || !canvas || !this.hasSelectionCenter || this.scene.is('vr-mode')) {
      this.callbacks.onSelectionAnchor(null); return;
    }
    camera.updateWorldMatrix(true, false);
    this.projectedCenter.copy(this.selectionCenter).applyMatrix4(this.robotAnchor.object3D.matrixWorld).project(camera);
    const { x, y, z } = this.projectedCenter;
    const visible = Number.isFinite(x) && Number.isFinite(y) && z >= -1 && z <= 1 && Math.abs(x) < 0.96 && Math.abs(y) < 0.92;
    if (!visible) { this.callbacks.onSelectionAnchor(null); return; }
    const width = canvas.clientWidth; const height = canvas.clientHeight;
    const centerX = (x + 1) * width / 2; const centerY = (1 - y) * height / 2;
    let left = centerX; let right = centerX; let top = centerY; let bottom = centerY;
    this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(this.robotAnchor.object3D.matrixWorld);
    for (let corner = 0; corner < 8; corner++) {
      this.projectedCorner.set(corner & 1 ? this.selectionBounds.max.x : this.selectionBounds.min.x,
        corner & 2 ? this.selectionBounds.max.y : this.selectionBounds.min.y,
        corner & 4 ? this.selectionBounds.max.z : this.selectionBounds.min.z).applyMatrix4(this.projection);
      if (!Number.isFinite(this.projectedCorner.x) || !Number.isFinite(this.projectedCorner.y)
        || this.projectedCorner.z < -1 || this.projectedCorner.z > 1) continue;
      const px = THREE.MathUtils.clamp((this.projectedCorner.x + 1) * width / 2, -width, width * 2);
      const py = THREE.MathUtils.clamp((1 - this.projectedCorner.y) * height / 2, -height, height * 2);
      left = Math.min(left, px); right = Math.max(right, px); top = Math.min(top, py); bottom = Math.max(bottom, py);
    }
    this.callbacks.onSelectionAnchor({ x: centerX, y: centerY, rect: { left, top, width: right - left, height: bottom - top } });
  }
  private drawHighlights(): void {
    const selected = new Set(this.selectedMeshes);
    const states = new Map<Mesh, VisualState>();
    const byComponent = new Map(this.map?.components.map(component => [component.id, componentSeverity(this.report?.findings ?? [], component.id)]));
    for (const mesh of this.meshes) {
      const ids = this.memberships.get(mesh) ?? [];
      const severities = ids.map(id => byComponent.get(id));
      const severity = severities.includes('critical') ? 'critical' : severities.includes('warning') ? 'warning'
        : severities.includes('info') ? 'info' : null;
      states.set(mesh, selected.has(mesh) ? 'selected' : severity);
    }
    this.partRenderer?.update(states, this.visibility.isolated ?? this.nearbyParts(), this.visibility.hidden, (mesh, state) => this.highlights.apply(mesh, state));
    const targets = this.partRenderer?.selectionTargets(selected) ?? [];
    this.selectionHighlight.setSeeThrough(this.visibility.isolated === null);
    this.selectionHighlight.set(targets);
    const bounds = this.meshBounds(targets);
    this.hasSelectionCenter = !bounds.isEmpty();
    if (this.hasSelectionCenter) {
      bounds.getCenter(this.selectionCenter);
      this.robotAnchor.object3D.worldToLocal(this.selectionCenter);
      this.selectionBounds.copy(bounds).applyMatrix4(this.robotAnchor.object3D.matrixWorld.clone().invert());
    }
    this.publishSelectionAnchor();
  }
  private refreshPanel(): void {
    this.vrPanel.setView(this.viewInfo());
    this.vrPanel.update(this.report, this.selection, this.map?.components ?? [], this.scenarios, this.connection, this.busy);
  }
  private handleAction(action: string): void {
    if (this.vrPanel.handleAction(action)) return;
    if (action.startsWith('panel:')) { this.vrPanel.setTab(action.slice(6)); return; }
    if (action.startsWith('report:')) { this.callbacks.onReport(action.slice(7)); return; }
    if (action.startsWith('scenario:')) { if (!this.busy) this.callbacks.onScenario(action.slice(9)); return; }
    if (action.startsWith('fault:')) { this.showFinding(action.slice(6)); this.callbacks.onFault(action.slice(6)); return; }
    switch (action) {
      case 'practice-robot': this.callbacks.onPractice(); return;
      case 'refresh-reports': this.callbacks.onRefreshReports(); return;
      case 'retry-workspace': this.callbacks.onRetryWorkspace(); return;
      case 'reset-view': this.reset(true); break;
      case 'clear-selection': this.clearSelection(); break;
      case 'isolate-selection': this.isolateSelection(); break;
      case 'hide-selection': this.hideSelection(); break;
      case 'show-all': this.showAll(); break;
      case 'view-nearby': case 'view-whole':
        if (action === 'view-nearby' && !this.selectedMeshes.length) {
          this.vrPanel.setNote('Point at a part and pull the trigger first, then choose Nearby parts.'); break;
        }
        this.vrPanel.setNote('');
        this.viewMode = action === 'view-nearby' ? 'nearby' : 'whole';
        this.drawHighlights(); this.refreshPanel(); break;
      case 'quality-balanced': this.setRenderQuality('balanced'); break;
      case 'quality-detail': this.setRenderQuality('detail'); break;
      case 'clear-faults': if (!this.busy) this.callbacks.onClearFaults(); break;
      case 'exit-vr': void this.exitVR(); break;
      case 'rotate-left': this.robotAnchor.object3D.rotation.y += Math.PI / 8; break;
      case 'rotate-right': this.robotAnchor.object3D.rotation.y -= Math.PI / 8; break;
      case 'smaller': this.robotAnchor.object3D.scale.setScalar(Math.max(0.35, this.robotAnchor.object3D.scale.x * 0.85)); break;
      case 'larger': this.robotAnchor.object3D.scale.setScalar(Math.min(1.8, this.robotAnchor.object3D.scale.x * 1.15)); break;
      case 'closer': this.robotAnchor.object3D.position.z = Math.min(-1.2, this.robotAnchor.object3D.position.z + 0.25); break;
      case 'farther': this.robotAnchor.object3D.position.z = Math.max(-4.5, this.robotAnchor.object3D.position.z - 0.25); break;
    }
    this.drawHighlights();
  }
  /** Source triangles, instances included. The temporary render buffers draw exactly these. */
  private countTriangles(): number {
    let total = 0;
    for (const mesh of this.meshes) {
      const geometry = mesh.geometry;
      const count = geometry.index?.count ?? geometry.getAttribute('position').count;
      total += count / 3 * (mesh instanceof THREE.InstancedMesh ? mesh.count : 1);
    }
    return Math.round(total);
  }

  /** Bounds in the model's own space, so moving or resizing the robot in VR does not change them. */
  private inModelSpace(meshes: Mesh[], inverse: InstanceType<typeof THREE.Matrix4>): Bounds {
    const box = meshBounds(THREE, meshes).applyMatrix4(inverse);
    return [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z];
  }

  /** While the robot is too heavy for a Quest 2, draw the issue's part and its neighbours. */
  private nearbyParts(): Set<Mesh> | null {
    if (this.viewMode !== 'nearby' || !this.selectedMeshes.length || !this.scene.is('vr-mode')) return null;
    this.modelEntity.object3D.updateWorldMatrix(true, false);
    const inverse = this.modelEntity.object3D.matrixWorld.clone().invert();
    if (!this.modelBounds.size) {
      for (const mesh of this.meshes) this.modelBounds.set(mesh, this.inModelSpace([mesh], inverse));
      this.wholeBounds = this.inModelSpace(this.meshes, inverse);
    }
    if (!this.wholeBounds) return null;
    const near = nearbyItems(this.modelBounds, this.inModelSpace(this.selectedMeshes, inverse), contextMargin(this.wholeBounds));
    // A CAD part is drawn whole, so a part that touches the area is included in full.
    const parts = new Set(near.map(mesh => this.owners.get(mesh) ?? mesh));
    this.nearbyShown = parts.size;
    return new Set(this.meshes.filter(mesh => parts.has(this.owners.get(mesh) ?? mesh)));
  }

  private viewInfo(): ViewInfo {
    return { mode: this.viewMode, heavy: this.heavyModel, triangles: this.modelTriangles,
      shown: this.nearbyShown, parts: this.partRenderer?.parts.size ?? 0 };
  }

  private startImmersive(): void {
    if (!this.root || !this.workspaceReady) return;
    this.viewMode = this.heavyModel && this.selectedMeshes.length ? 'nearby' : 'whole';
    const session = this.scene.renderer?.xr.getSession();
    const reportId = this.report?.mode === 'robot_analysis' ? this.report.id : null;
    const begin = () => {
      if (!this.scene.is('vr-mode') || this.destroyed) return;
      if (reportId !== (this.report?.mode === 'robot_analysis' ? this.report.id : null)) return;
      this.refreshHz = session?.frameRate ?? null;
      this.vrPanel.setRefresh(this.refreshHz);
      this.sampler = new FrameSampler(this.refreshHz);
      this.measurementReportId = reportId;
      this.vrPanel.setCheck('Headset check: starting. Keep looking at the robot.');
    };
    // Quest 2 offers 72 to 120 Hz. 72 Hz is Meta's target and leaves the most time for each frame.
    const rates = session?.supportedFrameRates ? Array.from(session.supportedFrameRates) : [];
    if (session && rates.includes(PREFERRED_HZ) && session.frameRate !== PREFERRED_HZ) {
      session.updateTargetFrameRate(PREFERRED_HZ).catch(() => undefined).finally(begin);
    } else begin();
    this.drawHighlights(); this.refreshPanel();
  }

  private finishCheck(): void {
    const sampler = this.sampler; this.sampler = null;
    const summary = sampler?.summary();
    if (!summary) { this.vrPanel.setCheck(''); return; }
    const memory: unknown = Reflect.get(performance, 'memory');
    const heap = typeof memory === 'object' && memory !== null && 'usedJSHeapSize' in memory && typeof memory.usedJSHeapSize === 'number'
      ? Math.round(memory.usedJSHeapSize / 1048576) : null;
    this.callbacks.onQuestCheck({ ...summary, report_id: this.measurementReportId, refresh_hz: this.refreshHz, draw_calls: this.lastStats?.calls ?? 0,
      triangles: Math.round(this.lastStats?.triangles ?? 0), model_triangles: this.modelTriangles,
      model_parts: this.partRenderer?.parts.size ?? null, view: this.viewMode, quality: this.quality,
      load_seconds: this.loadSeconds, heap_mb: heap, user_agent: navigator.userAgent.slice(0, 300) })
      .then(() => this.vrPanel.setCheck('Headset check saved on your computer.'))
      .catch(() => this.vrPanel.setCheck('Headset check could not be saved.'));
  }

  private async detectXR(): Promise<void> {
    if (!window.isSecureContext) {
      this.callbacks.onXRState({ kind: 'unavailable', reason: 'Open a trusted HTTPS URL on Quest to enable immersive VR.' }); return;
    }
    try {
      this.xrAvailable = await navigator.xr?.isSessionSupported('immersive-vr') ?? false;
      if (!this.destroyed) this.callbacks.onXRState(this.xrAvailable ? { kind: 'available' }
        : { kind: 'unavailable', reason: 'Immersive VR is not supported here. Open this page in Quest Browser.' });
    } catch {
      if (!this.destroyed) this.callbacks.onXRState({ kind: 'unavailable', reason: 'The browser could not check WebXR support.' });
    }
  }
  async enterVR(): Promise<void> {
    try { await this.scene.enterVR(); }
    catch (error) { this.callbacks.onNotice(`Could not enter VR. ${error instanceof Error ? error.message : 'Check browser permissions.'}`); }
  }
  private async exitVR(): Promise<void> {
    try { await this.scene.exitVR(); }
    catch { if (!this.destroyed) this.callbacks.onNotice('The browser could not exit VR. Use the headset browser exit control.'); }
  }
  dispose(): void {
    this.destroyed = true; ++this.loadEpoch; this.abort.abort(); this.resizeObserver.disconnect();
    this.manipulator.cancel();
    this.orbit?.dispose(); this.highlights.dispose(); this.selectionHighlight.dispose();
    this.partRenderer?.dispose();
    this.scene.pause(); this.scene.renderer?.setAnimationLoop(null);
    if (this.scene.is('vr-mode')) void this.exitVR();
    disposeObject(this.scene.object3D); this.scene.renderer?.dispose(); this.scene.remove();
  }
}
