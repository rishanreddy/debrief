import type { Entity } from 'aframe';
import type { Object3D } from 'three';
import type { DemoScenario, SceneReport } from '../types/diagnostics';
import type { ConnectionState, RobotComponent, SelectedObject, InspectionState, RenderStats } from '../types/viewer';
import { THREE, disposeObject, entity, text, listen } from './runtime';
import { objectIsVisible } from './cad/PartRenderer';
import { DEFAULT_REFRESH_HZ } from './questCheck';
import { QUEST_BUDGET } from './nearby';
import { vrTextPages } from './vrText';
import type { VRLibrary, VRWorkspaceStatus } from '../types/vr';

type Tab = 'fault' | 'checks' | 'evidence' | 'view' | 'reports';
const TABS: [string, Tab][] = [['Issue', 'fault'], ['Checks', 'checks'], ['Evidence', 'evidence'], ['View', 'view']];

export interface ViewInfo { mode: 'nearby' | 'whole'; heavy: boolean; triangles: number; shown: number; parts: number }

function button(parent: Entity, label: string, action: string, x: number, y: number, width = 0.7, wrapCount = 22): void {
  const element = entity({
    class: 'vr-interactable', position: `${x} ${y} 0.012`,
    geometry: `primitive: plane; width: ${width}; height: 0.15`,
    material: 'color: #303030; shader: flat; side: double',
    'robo-ui-button': `action: ${action}`,
  }, parent);
  const caption = text(element, label, '0 0.016 0.008', width * 0.9);
  caption.setAttribute('text', { align: 'center', anchor: 'center', baseline: 'center', wrapCount });
  const guardRaycast = () => {
    const mesh = element.getObject3D('mesh');
    if (!mesh) return;
    const original = mesh.raycast;
    mesh.raycast = function (ray, hits) { if (objectIsVisible(this)) original.call(this, ray, hits); };
  };
  if (element.getObject3D('mesh')) guardRaycast();
  else listen(element, 'object3dset', guardRaycast, { once: true });
}

function empty(parent: Entity, keep?: Entity): void {
  for (const child of [...parent.children]) {
    if (child === keep) continue;
    if ('object3D' in child && child.object3D instanceof THREE.Object3D) disposeObject(child.object3D);
    child.remove();
  }
}

export class VRDiagnosticPanel {
  readonly root: Entity;
  private readonly title: Entity;
  private readonly heading: Entity;
  private readonly body: Entity;
  private readonly status: Entity;
  private readonly actions: Entity;
  private readonly faults: Entity;
  private readonly tabs: Entity;
  private readonly contentPager: Entity;
  private readonly contentCounter: Entity;
  private readonly libraryControls: Entity;
  private readonly recoveryControls: Entity;
  private readonly pager: Entity;
  private readonly counter: Entity;
  private readonly viewControls: Entity;
  private readonly demoControls: Entity;
  private readonly performance: Entity;
  private readonly viewStatus: Entity;
  private tab: Tab = 'fault';
  private renderDetail: () => void = () => {};
  private listKey = '';
  private pagerKey = '';
  private view: ViewInfo = { mode: 'whole', heavy: false, triangles: 0, shown: 0, parts: 0 };
  private quality: InspectionState['quality'] = 'balanced';
  private check = '';
  private note = '';
  private refreshHz = DEFAULT_REFRESH_HZ;
  private currentId: string | null = null;
  private library: VRLibrary | undefined;
  private libraryIndex = 0;
  private contentKey = '';
  private contentIndex = 0;
  private contentPages = [''];
  private libraryKey = '';
  private workspaceStatus: VRWorkspaceStatus = { kind: 'ready' };

  constructor(scene: Entity) {
    this.root = entity({ position: '1.65 1.42 -2.05', rotation: '0 -25 0', visible: 'false' }, scene);
    entity({ geometry: 'primitive: plane; width: 1.65; height: 2.3',
      material: 'color: #171717; shader: flat; side: double' }, this.root);
    this.title = text(this.root, 'Debrief  /  Demo diagnostics', '-0.73 1.04 0.014', 1.5, '#80c6e5');
    this.status = text(this.root, 'Connecting to backend...', '-0.73 0.92 0.014', 1.5);
    this.heading = text(this.root, 'Select a robot component', '-0.73 0.79 0.014', 1.5);
    this.heading.setAttribute('text', 'wrapCount', 32);
    this.tabs = entity({}, this.root);
    this.drawTabs();
    this.pager = entity({}, this.root);
    // Fourteen characters across the gap between Previous and Next, so it reads at arm's length.
    this.counter = text(this.pager, '', '0 0.38 0.014', 0.42, '#dce8f2');
    this.counter.setAttribute('text', { align: 'center', anchor: 'center', baseline: 'center', wrapCount: 14 });
    this.body = text(this.root, 'Point a controller at the robot and press its trigger.', '-0.73 0.25 0.014', 1.5);
    this.contentPager = entity({ visible: 'false' }, this.root);
    this.contentCounter = text(this.contentPager, '', '0 -0.59 0.014', 0.5);
    this.contentCounter.setAttribute('text', { align: 'center', anchor: 'center', baseline: 'center', wrapCount: 16 });
    button(this.contentPager, 'Back', 'text-previous', -0.52, -0.59, 0.4);
    button(this.contentPager, 'More', 'text-next', 0.52, -0.59, 0.4);
    this.libraryControls = entity({ visible: 'false' }, this.root);
    this.recoveryControls = entity({ visible: 'false' }, this.root);
    button(this.recoveryControls, 'Retry robot', 'retry-workspace', 0, -0.4, 1.45);
    this.performance = text(this.root, 'Measuring render loop...', '-0.73 -0.73 0.014', 1.5, '#b0b0b0');
    this.faults = entity({}, this.root);
    this.actions = entity({}, this.root);
    this.viewControls = entity({ visible: 'false' }, this.root);
    button(this.viewControls, 'Nearby parts', 'view-nearby', -0.38, -0.3);
    button(this.viewControls, 'Whole robot', 'view-whole', 0.38, -0.3);
    button(this.viewControls, 'Balanced', 'quality-balanced', -0.38, -0.5);
    button(this.viewControls, 'Detail', 'quality-detail', 0.38, -0.5);
    button(this.root, 'Reset view', 'reset-view', -0.38, -0.88);
    // Only the practice scenarios have faults to clear; a saved report has none.
    this.demoControls = entity({}, this.root);
    button(this.demoControls, 'Clear faults', 'clear-faults', 0.38, -0.88);
    button(this.root, 'Exit VR', 'exit-vr', 0, -1.06, 1.45);

    const transforms = entity({ position: '-1.4 1.42 -1.95', rotation: '0 25 0', visible: 'true' }, this.root);
    // This independent workspace panel is attached to the scene, not the diagnostic panel transform.
    scene.append(transforms);
    transforms.setAttribute('visible', false);
    entity({ geometry: 'primitive: plane; width: 1.25; height: 2.3',
      material: 'color: #171717; shader: flat; side: double' }, transforms);
    text(transforms, 'Model controls', '-0.54 1.04 0.01', 1.1);
    text(transforms, 'Grips: move / resize   A: bring panels', '-0.54 0.91 0.01', 1.1, '#8da7bd');
    button(transforms, 'Rotate left', 'rotate-left', -0.3, 0.73, 0.54);
    button(transforms, 'Rotate right', 'rotate-right', 0.3, 0.73, 0.54);
    button(transforms, 'Smaller', 'smaller', -0.3, 0.52, 0.54);
    button(transforms, 'Larger', 'larger', 0.3, 0.52, 0.54);
    button(transforms, 'Closer', 'closer', -0.3, 0.31, 0.54);
    button(transforms, 'Farther', 'farther', 0.3, 0.31, 0.54);
    button(transforms, 'Isolate', 'isolate-selection', -0.3, 0.1, 0.54);
    button(transforms, 'Hide part', 'hide-selection', 0.3, 0.1, 0.54);
    button(transforms, 'Show all parts', 'show-all', 0, -0.11, 1.12);
    this.viewStatus = text(transforms, 'All original parts visible', '-0.54 -0.23 0.01', 1.1, '#8da7bd');
    transforms.append(this.actions);
    button(transforms, 'Clear selection', 'clear-selection', 0, -1.02, 1.12);
    this.transformPanel = transforms;
    this.setTab('fault');
  }

  private readonly transformPanel: Entity;

  private drawTabs(): void {
    empty(this.tabs);
    const tabs: [string, Tab][] = this.library ? [...TABS, ['Reports', 'reports']] : TABS;
    const step = 1.44 / tabs.length;
    tabs.forEach(([label, tab], index) => button(this.tabs, label, `panel:${tab}`,
      (index - (tabs.length - 1) / 2) * step, 0.53, step - 0.02, 10));
  }

  setLibrary(library: VRLibrary | undefined): void {
    const hadLibrary = this.library !== undefined;
    const previous = this.library;
    this.library = library;
    if (hadLibrary !== (library !== undefined)) this.drawTabs();
    if (library?.kind === 'ready') {
      if (previous?.kind !== 'ready' || previous.selectedId !== library.selectedId) {
        this.libraryIndex = Math.max(0, library.reports.findIndex(report => report.id === library.selectedId));
      }
      this.libraryIndex = Math.min(this.libraryIndex, Math.max(0, library.reports.length - 1));
    }
    if (!library && this.tab === 'reports') this.setTab('fault');
    else this.renderDetail();
  }

  setWorkspaceStatus(status: VRWorkspaceStatus): void { this.workspaceStatus = status; this.renderDetail(); }

  handleAction(action: string): boolean {
    if (action === 'text-previous' || action === 'text-next') {
      this.contentIndex = (this.contentIndex + (action === 'text-next' ? 1 : -1) + this.contentPages.length) % this.contentPages.length;
      this.renderDetail(); return true;
    }
    if (action === 'library-previous' || action === 'library-next') {
      if (this.library?.kind === 'ready' && this.library.reports.length) {
        this.libraryIndex = (this.libraryIndex + (action === 'library-next' ? 1 : -1) + this.library.reports.length) % this.library.reports.length;
        this.renderDetail();
      }
      return true;
    }
    return false;
  }

  private content(value: string): void {
    if (value !== this.contentKey) { this.contentKey = value; this.contentIndex = 0; this.contentPages = vrTextPages(value); }
    this.body.setAttribute('text', 'value', this.contentPages[this.contentIndex] ?? '');
    this.body.setAttribute('text', 'wrapCount', 48);
    this.contentPager.setAttribute('visible', this.contentPages.length > 1);
    this.contentCounter.setAttribute('text', 'value', `Page ${this.contentIndex + 1} of ${this.contentPages.length}`);
  }

  private renderLibrary(): void {
    const library = this.library;
    const report = library?.kind === 'ready' ? library.reports[this.libraryIndex] : undefined;
    this.heading.setAttribute('text', 'value', 'Saved reports');
    this.body.setAttribute('text', 'wrapCount', 48);
    this.body.setAttribute('text', 'value', library?.kind === 'loading' ? 'Loading saved reports...'
      : library?.kind === 'error' ? `Reports could not be loaded.\n${library.message}\nChoose Refresh reports to try again.`
      : report ? `${report.title.slice(0, 180)}\n\n${report.summary}${library?.kind === 'ready' && report.id === library.selectedId ? '\n\nCurrently open' : ''}`
      : 'No saved reports yet. Add a robot log on the computer, then choose Refresh reports. You can try the labeled practice robot now.');
    const key = JSON.stringify([library, this.libraryIndex]);
    if (key === this.libraryKey) return;
    this.libraryKey = key;
    empty(this.libraryControls);
    this.counter.setAttribute('text', 'value', library?.kind === 'ready' && report ? `Report ${this.libraryIndex + 1} of ${library.reports.length}` : '');
    empty(this.pager, this.counter);
    if (library?.kind === 'ready' && library.reports.length > 1) {
      button(this.pager, 'Previous report', 'library-previous', -0.52, 0.38, 0.44, 14);
      button(this.pager, 'Next report', 'library-next', 0.52, 0.38, 0.44, 14);
    }
    if (report) button(this.libraryControls, 'Open report', `report:${report.id}`, 0, -0.26, 1.45);
    button(this.libraryControls, 'Refresh reports', 'refresh-reports', -0.38, -0.46);
    button(this.libraryControls, 'Practice robot', 'practice-robot', 0.38, -0.46);
  }

  setPerformance(stats: RenderStats): void {
    const slow = stats.immersive && stats.fps < this.refreshHz * 0.9;
    this.performance.setAttribute('text', 'value',
      `${stats.fps} of ${this.refreshHz} FPS  /  ${stats.calls} draws  /  ${(stats.triangles / 1e6).toFixed(2)}M triangles`);
    this.performance.setAttribute('text', 'color', slow ? '#e8b862' : '#8da7bd');
  }
  /** The finding to show, chosen by Previous and Next or by the page. Pointing at a part clears it. */
  focusFinding(id: string | null): void { this.currentId = id; }
  setRefresh(hz: number | null): void { this.refreshHz = hz ?? DEFAULT_REFRESH_HZ; }
  setView(view: ViewInfo): void { this.view = view; this.renderDetail(); }
  setNote(message: string): void { this.note = message; if (this.tab === 'view') this.renderDetail(); }
  setCheck(message: string): void { this.check = message; if (this.tab === 'view') this.renderDetail(); }
  setInspection(state: InspectionState): void {
    this.quality = state.quality;
    this.viewStatus.setAttribute('text', 'value', state.isolated ? 'Selection isolated. B shows all parts.'
      : state.hiddenMeshes ? 'Parts hidden. B restores the robot.' : 'All original parts visible. Y resets view.');
    if (this.tab === 'view') this.renderDetail();
  }
  setTab(tab: string): void {
    if (tab !== 'fault' && tab !== 'checks' && tab !== 'evidence' && tab !== 'view' && tab !== 'reports') return;
    if (tab === 'reports' && !this.library) return;
    if (this.tab !== tab) { this.contentKey = ''; this.pagerKey = ''; this.libraryKey = ''; }
    this.tab = tab;
    this.pager.setAttribute('visible', tab === 'fault' || tab === 'reports');
    this.viewControls.setAttribute('visible', tab === 'view');
    this.libraryControls.setAttribute('visible', tab === 'reports');
    this.faults.setAttribute('visible', tab === 'fault');
    this.renderDetail();
  }
  recenter(camera: Object3D): void {
    const position = camera.getWorldPosition(new THREE.Vector3());
    const forward = camera.getWorldDirection(new THREE.Vector3());
    const yaw = Math.atan2(-forward.x, -forward.z);
    const up = new THREE.Vector3(0, 1, 0);
    for (const [panel, x, turn] of [[this.root, 1.5, -25], [this.transformPanel, -1.3, 25]] satisfies [Entity, number, number][]) {
      panel.object3D.position.copy(new THREE.Vector3(x, -0.15, -1.9).applyAxisAngle(up, yaw).add(position));
      panel.object3D.rotation.set(0, yaw + THREE.MathUtils.degToRad(turn), 0);
    }
  }

  show(visible: boolean): void {
    this.root.setAttribute('visible', visible);
    this.transformPanel.setAttribute('visible', visible);
  }

  private viewText(): string {
    const { mode, heavy, triangles, shown, parts } = this.view;
    const size = (triangles / 1e6).toFixed(2);
    const budget = (QUEST_BUDGET.triangles / 1e6).toFixed(2);
    return [`Robot view: ${mode === 'nearby' ? `nearby parts (${shown} of ${parts})` : 'whole robot'}`,
      heavy ? `This robot has ${size}M triangles. The Quest 2 triangle budget is ${budget}M. The issue and its neighbours come first. Nothing is removed.`
        : `This robot has ${size}M triangles. The Quest 2 triangle budget is ${budget}M. Performance still needs a physical headset check.`,
      `Detail: ${this.quality === 'detail' ? 'Detail' : 'Balanced'}`, this.note, this.check].filter(Boolean).join('\n');
  }

  update(report: SceneReport | null, selection: SelectedObject | null,
    components: RobotComponent[], scenarios: DemoScenario[], connection: ConnectionState, busy: boolean): void {
    const component = components.find(candidate => candidate.id === selection?.componentId);
    const findings = report?.findings ?? [];
    const finding = findings.find(candidate => candidate.id === this.currentId)
      ?? (selection ? findings.find(candidate => candidate.component_id === selection.componentId) : findings[0]);
    this.status.setAttribute('text', 'value', connection === 'connecting' ? 'Connecting to diagnostic server...'
      : connection === 'disconnected' ? 'Backend offline. Any displayed report is stale.'
      : `${report?.mode === 'robot_analysis' ? 'Causes unverified' : busy ? 'Updating demo...' : 'Demo data only'} | ${report?.status ?? 'connecting'} | ${findings.length} ${findings.length === 1 ? 'finding' : 'findings'}`);
    this.title.setAttribute('text', 'value', `Debrief  /  ${report?.mode === 'robot_analysis' ? 'Saved log report' : 'Demo diagnostics'}`);
    this.status.setAttribute('text', 'color', connection === 'connected' ? '#e8b862' : '#f16d73');
    this.renderDetail = () => {
      const heading = component?.name ?? selection?.name ?? finding?.title
        ?? (report?.mode === 'robot_analysis' ? 'No issue found in assessed data' : report ? 'Robot healthy' : 'Waiting for diagnostics');
      const headingCharacters = Array.from(heading);
      this.heading.setAttribute('text', 'value', headingCharacters.length > 56 ? `${headingCharacters.slice(0, 53).join('')}...` : heading);
      this.contentPager.setAttribute('visible', false);
      const ready = this.workspaceStatus.kind === 'ready';
      this.recoveryControls.setAttribute('visible', this.workspaceStatus.kind === 'error' && this.tab !== 'reports');
      this.pager.setAttribute('visible', this.tab === 'reports' || ready && this.tab === 'fault');
      this.viewControls.setAttribute('visible', ready && this.tab === 'view');
      if (this.tab === 'reports') { this.renderLibrary(); return; }
      if (this.workspaceStatus.kind !== 'ready') {
        this.heading.setAttribute('text', 'value', this.workspaceStatus.kind === 'error' ? 'Report could not be opened' : 'Opening report');
        this.content(`${this.workspaceStatus.message}\n\n${this.workspaceStatus.kind === 'error' ? 'Choose Retry robot to try again, or Reports to open another saved log.' : 'The previous robot is hidden while this report loads.'}`);
        return;
      }
      if (this.tab === 'view') { this.content(this.viewText()); this.contentPager.setAttribute('visible', false); return; }
      const content = finding ? this.tab === 'checks'
        ? ['Recommended checks', ...finding.recommended_checks.map((check, index) => `${index + 1}. ${check}`)].join('\n')
        : this.tab === 'evidence' ? [report?.mode === 'robot_analysis' ? 'Original log evidence' : 'Simulated evidence', ...finding.evidence.map(value => `- ${value}`)].join('\n')
        : [`${finding.severity.toUpperCase()}  /  ${finding.timestamp_seconds.toFixed(1)}s in ${report?.mode === 'robot_analysis' ? 'robot' : 'simulated'} log`, finding.title, finding.description,
          'Select Checks for troubleshooting steps.'].join('\n')
        : selection ? `${selection.name}\n${selection.meshCount} original surfaces selected.\n\n${component?.description ?? 'No diagnostic role assigned. Assign this part using Team component setup on the webpage.'}\n\nUse Isolate to inspect the part or Hide part to reach components behind it.`
          : report?.mode === 'robot_analysis' ? 'No finding is selected. This does not establish robot health. Unrecorded faults can still be present.'
          : report ? 'No simulated faults.\n\nPoint at a robot part and press a trigger.\n\nHold one grip to move the model. Hold both grips to resize and turn it.\n\nChoose a demo on the left panel.'
            : 'No diagnostic report received. Reconnect the backend to use demo scenarios.';
      this.content(content);
      if (this.tab === 'fault') this.page(findings, finding?.id);
    };
    this.demoControls.setAttribute('visible', report?.mode !== 'robot_analysis');
    this.renderDetail();
    const key = JSON.stringify([scenarios.map(scenario => [scenario.id, scenario.name]), findings.map(fault => [fault.id, fault.severity])]);
    if (key === this.listKey) return;
    this.listKey = key;
    // Only these small lists change with diagnostics. The scene and model stay mounted.
    for (const container of [this.actions, this.faults]) {
      for (const object of [...container.object3D.children]) disposeObject(object);
      container.replaceChildren();
    }
    const available = scenarios.filter(scenario => scenario.id !== 'healthy').slice(0, 3);
    available.forEach((scenario, index) => {
      button(this.actions, scenario.name, `scenario:${scenario.id}`, 0, -0.43 - index * 0.19, 1.12);
    });
  }

  /** Previous and Next walk every finding, however many a real report has. */
  private page(findings: SceneReport['findings'], currentId: string | undefined): void {
    const key = JSON.stringify([findings.map(fault => fault.id), currentId]);
    if (key === this.pagerKey) return;
    this.pagerKey = key;
    for (const object of [...this.pager.object3D.children]) if (object !== this.counter.object3D) disposeObject(object);
    for (const child of [...this.pager.children]) if (child !== this.counter) child.remove();
    if (findings.length < 2) {
      this.counter.setAttribute('text', 'value', '');
      const fault = findings[0];
      if (fault) button(this.pager, `Inspect ${fault.severity} fault`, `fault:${fault.id}`, 0, 0.38, 1.45);
      return;
    }
    const index = findings.findIndex(fault => fault.id === currentId);
    const previous = findings[(Math.max(index, 0) - 1 + findings.length) % findings.length];
    const next = findings[(index + 1) % findings.length];
    this.counter.setAttribute('text', 'value', index < 0 ? `${findings.length} findings` : `Finding ${index + 1} of ${findings.length}`);
    if (previous && next) {
      button(this.pager, 'Previous', `fault:${previous.id}`, -0.5, 0.38, 0.44);
      button(this.pager, 'Next', `fault:${next.id}`, 0.5, 0.38, 0.44);
    }
  }
}
