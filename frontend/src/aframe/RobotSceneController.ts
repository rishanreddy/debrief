import type { Entity, Scene } from 'aframe';
import type { Mesh, Object3D } from 'three';
import { z } from 'zod';
import { componentSeverity, type DemoScenario, type DiagnosticReport } from '../types/diagnostics';
import { componentMapSchema, modelCatalogSchema, type ComponentMap, type ConnectionState, type ModelKind,
  type ModelState, type NodeInfo, type SelectedObject, type XRState, type InspectionState, type RenderStats } from '../types/viewer';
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
}
const pickedSchema = z.object({ object: z.instanceof(THREE.Object3D) });
const actionSchema = z.object({ action: z.string() });
const performanceSchema = z.object({ fps: z.number(), calls: z.number(), triangles: z.number(), immersive: z.boolean() });

export class RobotSceneController {
  readonly scene: Scene;
  private readonly abort = new AbortController();
  private readonly robotAnchor: Entity;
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
  private readonly outlines = new THREE.Group();
  private selection: SelectedObject | null = null;
  private selectedMeshes: Mesh[] = [];
  private report: DiagnosticReport | null = null;
  private scenarios: DemoScenario[] = [];
  private connection: ConnectionState = 'connecting';
  private busy = true;
  private diagnosticsKey = '';
  private modelCenter = new THREE.Vector3(0, 0.85, -2.25);
  private modelKind: ModelKind = 'cad';
  private loadEpoch = 0;
  private destroyed = false;
  private xrAvailable = false;
  private readonly resizeObserver: ResizeObserver;

  constructor(host: HTMLDivElement, private callbacks: SceneCallbacks) {
    registerInteractions();
    this.scene = document.createElement('a-scene');
    this.scene.setAttribute('embedded', '');
    this.scene.setAttribute('xr-mode-ui', 'enabled: false');
    this.scene.setAttribute('device-orientation-permission-ui', 'enabled: false');
    this.scene.setAttribute('loading-screen', 'enabled: false');
    this.scene.setAttribute('renderer', 'antialias: true; colorManagement: true; precision: medium; highRefreshRate: false; foveationLevel: 1; maxCanvasWidth: 2048; maxCanvasHeight: 2048');
    this.scene.setAttribute('background', 'color: #101b29');
    this.scene.setAttribute('webxr', 'referenceSpaceType: local-floor; optionalFeatures: bounded-floor');
    this.scene.setAttribute('gltf-model', 'dracoDecoderPath: /vendor/draco/; basisTranscoderPath: /vendor/basis/; meshoptDecoderPath: /vendor/meshopt/meshopt_decoder.js');
    this.scene.setAttribute('keyboard-shortcuts', 'enterVR: false');
    this.scene.setAttribute('inspector', 'url: ');
    entity({ light: 'type: ambient; intensity: 1.5; color: #b9cfeb' }, this.scene);
    entity({ light: 'type: directional; intensity: 2.3; color: #fff1da', position: '2 5 3' }, this.scene);
    entity({ light: 'type: directional; intensity: 1.1; color: #8dc7e5', position: '-4 2 -4' }, this.scene);
    const workspace = entity({}, this.scene);
    const grid = new THREE.GridHelper(12, 24, '#314963', '#1d3044');
    grid.position.set(0, 0, -2.25); workspace.setObject3D('grid', grid);
    entity({ geometry: 'primitive: cylinder; radius: 1.38; height: 0.045; segmentsRadial: 64',
      material: 'color: #1b2d40; roughness: 0.85; metalness: 0.25', position: '0 0.025 -2.25' }, this.scene);
    const rig = entity({ id: 'camera-rig' }, this.scene);
    this.camera = entity({ camera: 'near: 0.02; far: 80; fov: 45',
      'look-controls': 'enabled: false; mouseEnabled: false; touchEnabled: false; magicWindowTrackingEnabled: false',
      'wasd-controls': 'enabled: false' }, rig);
    for (const hand of ['left', 'right']) {
      entity({ id: `${hand}-controller`, 'laser-controls': `hand: ${hand}`,
        raycaster: 'objects: .robot-interactable, .vr-interactable; enabled: false; far: 10; interval: 30; showLine: true; lineColor: #80c6e5',
      }, rig);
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
    this.robotAnchor.object3D.add(this.outlines);
    this.vrPanel = new VRDiagnosticPanel(this.scene);
    const signal = this.abort.signal;
    listen(this.scene, 'robo-vr-tick', () => this.manipulator.tick(), { signal });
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
        this.callbacks.onPerformance(result.data);
        this.vrPanel.setPerformance(result.data);
      }
    }, { signal });
    listen(this.scene, 'enter-vr', () => {
      // local-floor already supplies physical headset height through the XR pose.
      this.camera.object3D.position.set(0, 0, 0);
      this.camera.object3D.rotation.set(0, 0, 0);
      this.camera.object3D.updateMatrix();
      this.camera.setAttribute('look-controls', 'enabled', true);
      this.setControllerRaycasting(true);
      this.vrPanel.show(true); this.callbacks.onXRState({ kind: 'immersive' });
    }, { signal });
    listen(this.scene, 'exit-vr', () => {
      this.manipulator.cancel();
      this.camera.setAttribute('look-controls', 'enabled', false);
      this.setControllerRaycasting(false);
      this.vrPanel.show(false);
      queueMicrotask(() => {
        if (this.destroyed) return;
        this.camera.object3D.matrixAutoUpdate = true;
        this.orbit?.reset(this.modelCenter);
      });
      this.callbacks.onXRState(this.xrAvailable ? { kind: 'available' }
        : { kind: 'unavailable', reason: 'Immersive VR is unavailable in this browser.' });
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
    this.orbit.reset(this.modelCenter);
    this.applyRenderQuality();
    this.scene.canvas.setAttribute('aria-label', 'Interactive robot. Drag to rotate, scroll to zoom, click a part to inspect.');
    this.scene.canvas.setAttribute('tabindex', '0');
    this.scene.canvas.addEventListener('keydown', event => {
      if (event.key === 'Escape') this.clearSelection();
      if (event.key === 'r' || event.key === 'R') this.reset();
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
    try {
      const response = await fetch(import.meta.env.VITE_COMPONENT_MAP_URL || '/models/component-map.json',
        { signal: this.abort.signal, cache: 'no-cache' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data: unknown = await response.json();
      this.configuredMap = componentMapSchema.parse(data);
      this.map = this.configuredMap;
      if (this.destroyed) return;
      const mode: string = import.meta.env.VITE_MODEL_MODE || 'auto';
      if (!['auto', 'cad', 'placeholder'].includes(mode)) throw new Error('VITE_MODEL_MODE must be auto, cad, or placeholder');
      await this.loadModel(mode === 'placeholder' ? 'placeholder' : 'cad', mode === 'auto');
    } catch (error) {
      if (!this.destroyed) this.callbacks.onModelState({ kind: 'error',
        message: `Could not initialize model or component map. ${error instanceof Error ? error.message : 'Check asset paths.'}` });
    }
  }

  private releaseModel(): void {
    this.highlights.dispose(); this.clearOutlines();
    this.partRenderer?.dispose(); this.partRenderer = null; this.owners.clear(); this.visibility.showAll();
    if (this.root) disposeObject(this.root);
    this.root = null; this.paths.clear(); this.meshes = []; this.mappedMeshes.clear(); this.memberships.clear();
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
    this.callbacks.onModelState({ kind: 'loading', message: 'Loading robot CAD and its geometry. Large assemblies may take a moment.' });
    try {
      const configuredUrl: string = import.meta.env.VITE_MODEL_URL?.trim() || '';
      let url = configuredUrl;
      if (!url) {
        const response = await fetch('/models/catalog.json', { signal: this.abort.signal, cache: 'no-cache' });
        if (!response.ok) throw new Error(`Model discovery failed (HTTP ${response.status}). Rebuild the frontend or restart Vite.`);
        const data: unknown = await response.json();
        const catalog = modelCatalogSchema.parse(data);
        if (epoch !== this.loadEpoch || this.destroyed) return;
        if (catalog.kind === 'ambiguous') {
          throw new Error(`Found ${catalog.candidates.length} CAD exports. Keep one .gltf or .glb in frontend/public/models/robot/, or set VITE_MODEL_URL in .env and restart Vite.`);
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
        const message = 'No CAD model found. Put one .gltf or .glb and its resources in frontend/public/models/robot/.';
        if (!allowFallback) throw new Error(message);
        this.callbacks.onNotice(`${message} Using the demonstration robot.`);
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
    this.map = this.configuredMap;
    const root = createPlaceholder();
    this.modelEntity.setObject3D('mesh', root);
    this.finishModel(root, 'placeholder');
  }

  private finishModel(root: Object3D, kind: ModelKind): void {
    if (!this.map) return;
    this.root = root; this.modelKind = kind;
    this.paths = indexHierarchy(root);
    this.meshes = [...this.paths.keys()].filter((object): object is Mesh => object instanceof THREE.Mesh);
    this.owners = new Map(this.meshes.map(mesh => [mesh, cadOwner(mesh)]));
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
    // A-Frame and desktop rays share the cached visible render targets. Returning
    // false tells Three r184 not to recurse through tens of thousands of CAD faces.
    root.raycast = (ray, hits) => {
      ray.intersectObjects(this.partRenderer?.pickTargets() ?? [], false, hits); return false;
    };
    this.reset(); this.refreshMapping();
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
      isMesh: this.partRenderer?.parts.has(object) ?? object instanceof THREE.Mesh, componentIds: this.memberships.get(object) ?? [],
    }));
    this.drawHighlights(); this.refreshPanel();
    this.callbacks.onHierarchy(nodes, this.map);
    this.callbacks.onModelState({ kind: 'ready', modelKind: this.modelKind, meshes: this.meshes.length,
      parts: this.partRenderer?.parts.size ?? this.meshes.length, renderMeshes: this.partRenderer?.renderMeshes ?? this.meshes.length,
      nodes: nodes.length, unmapped: this.map.components.filter(component => !this.mappedMeshes.get(component.id)?.length).map(component => component.id) });
  }

  setComponentMap(map: ComponentMap): void {
    if (this.modelKind !== 'cad' || !this.root || !this.mappingKey) return;
    map = { ...map, cad_hierarchy_key: this.hierarchyKey };
    const orientationChanged = this.map?.model_rotation_degrees.some((value, index) => value !== map.model_rotation_degrees[index]);
    this.map = map;
    if (orientationChanged) { this.normalizeOriginalModel(); this.reset(); }
    try { localStorage.setItem(this.mappingKey, JSON.stringify(map)); }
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

  private selectObject(object: Object3D): void {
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
    if (!first) { this.callbacks.onNotice(`No CAD meshes are mapped to ${id}. Select a CAD node, then assign it in Team component setup below.`); return; }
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
  clearSelection(): void {
    this.selection = null; this.selectedMeshes = []; this.callbacks.onSelection(null);
    this.drawHighlights(); this.refreshPanel();
  }
  focusSelection(): void {
    if (!this.selectedMeshes.length || this.scene.is('vr-mode')) return;
    const box = this.meshBounds(this.selectedMeshes);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3()).length();
    this.orbit?.focus(center, Math.max(size * 2, 0.7));
  }
  reset(): void {
    this.manipulator.cancel();
    this.visibility.showAll(); this.publishInspection();
    this.robotAnchor.object3D.position.set(0, 0.06, -2.25);
    this.robotAnchor.object3D.rotation.set(0, 0, 0); this.robotAnchor.object3D.scale.setScalar(1);
    this.orbit?.reset(this.modelCenter); this.drawHighlights();
  }
  view(view: 'front' | 'top' | 'perspective'): void { this.orbit?.view(view); }
  zoom(factor: number): void { this.orbit?.zoom(factor); }

  isolateSelection(): void { this.visibility.isolate(this.selectedMeshes); this.drawHighlights(); this.publishInspection(); }
  hideSelection(): void { this.visibility.hide(this.selectedMeshes); this.clearSelection(); this.publishInspection(); }
  showAll(): void { this.visibility.showAll(); this.drawHighlights(); this.publishInspection(); }
  setRenderQuality(quality: InspectionState['quality']): void { this.quality = quality; this.applyRenderQuality(); this.publishInspection(); }
  private applyRenderQuality(): void {
    this.scene.renderer?.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.quality === 'balanced' ? 1.25 : 2));
    // renderer is a scene system, not an entity component. A three-argument
    // setAttribute would replace the entire system attribute with a field name.
    this.scene.renderer?.xr.setFoveation(this.quality === 'balanced' ? 1 : 0);
  }
  private revealSelected(): void {
    for (const mesh of this.selectedMeshes) this.visibility.hidden.delete(mesh);
    if (this.visibility.isolated) this.visibility.isolate(this.selectedMeshes);
    this.publishInspection();
  }
  private publishInspection(): void {
    const state = { isolated: this.visibility.isolated !== null, hiddenMeshes: this.visibility.hidden.size, quality: this.quality };
    this.callbacks.onInspection(state); this.vrPanel.setInspection(state);
  }

  setDiagnostics(report: DiagnosticReport | null, scenarios: DemoScenario[], connection: ConnectionState, busy: boolean): void {
    const key = JSON.stringify([report, scenarios, connection, busy]);
    if (key === this.diagnosticsKey) return;
    this.diagnosticsKey = key;
    this.report = report; this.scenarios = scenarios; this.connection = connection; this.busy = busy;
    this.drawHighlights(); this.refreshPanel();
  }
  private meshBounds(meshes: Mesh[]) {
    this.scene.object3D.updateMatrixWorld(true);
    const box = new THREE.Box3();
    for (const mesh of meshes) {
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      if (mesh.geometry.boundingBox) box.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
    }
    return box;
  }
  private clearOutlines(): void {
    for (const helper of [...this.outlines.children]) { disposeObject(helper); this.outlines.remove(helper); }
  }
  private outline(meshes: Mesh[], color: string): void {
    if (!meshes.length) return;
    const visible = meshes.filter(mesh => !this.visibility.hidden.has(mesh) && (!this.visibility.isolated || this.visibility.isolated.has(mesh)));
    if (!visible.length) return;
    const box = this.meshBounds(visible).applyMatrix4(this.robotAnchor.object3D.matrixWorld.clone().invert()).expandByScalar(0.01);
    const helper = new THREE.Box3Helper(box, new THREE.Color(color));
    for (const material of Array.isArray(helper.material) ? helper.material : [helper.material]) {
      material.depthTest = false; material.transparent = true; material.opacity = 0.85;
    }
    this.outlines.add(helper);
  }
  private drawHighlights(): void {
    this.clearOutlines();
    const selected = new Set(this.selectedMeshes);
    const states = new Map<Mesh, VisualState>();
    const byComponent = new Map(this.map?.components.map(component => [component.id, componentSeverity(this.report?.findings ?? [], component.id)]));
    for (const mesh of this.meshes) {
      const ids = this.memberships.get(mesh) ?? [];
      const severities = ids.map(id => byComponent.get(id));
      const severity = severities.includes('critical') ? 'critical' : severities.includes('warning') ? 'warning'
        : severities.includes('info') ? 'info' : null;
      states.set(mesh, severity ?? (selected.has(mesh) ? 'selected' : null));
    }
    this.partRenderer?.update(states, this.visibility.isolated, this.visibility.hidden, (mesh, state) => this.highlights.apply(mesh, state));
    for (const finding of this.report?.findings ?? []) {
      this.outline(this.mappedMeshes.get(finding.component_id) ?? [], STATE_COLORS[finding.severity]);
    }
    if (this.selection) this.outline(this.selectedMeshes, STATE_COLORS.selected);
  }
  private refreshPanel(): void {
    this.vrPanel.update(this.report, this.selection, this.map?.components ?? [], this.scenarios, this.connection, this.busy);
  }
  private handleAction(action: string): void {
    if (action.startsWith('panel:')) { this.vrPanel.setTab(action.slice(6)); return; }
    if (action.startsWith('scenario:')) { if (!this.busy) this.callbacks.onScenario(action.slice(9)); return; }
    if (action.startsWith('fault:')) { this.callbacks.onFault(action.slice(6)); return; }
    switch (action) {
      case 'reset-view': this.reset(); break;
      case 'clear-selection': this.clearSelection(); break;
      case 'isolate-selection': this.isolateSelection(); break;
      case 'hide-selection': this.hideSelection(); break;
      case 'show-all': this.showAll(); break;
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
    this.orbit?.dispose(); this.highlights.dispose(); this.clearOutlines();
    this.partRenderer?.dispose();
    this.scene.pause(); this.scene.renderer?.setAnimationLoop(null);
    if (this.scene.is('vr-mode')) void this.exitVR();
    disposeObject(this.scene.object3D); this.scene.renderer?.dispose(); this.scene.remove();
  }
}
