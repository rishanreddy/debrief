import type { Entity } from 'aframe';
import type { Object3D } from 'three';
import type { DemoScenario, DiagnosticReport } from '../types/diagnostics';
import type { ConnectionState, RobotComponent, SelectedObject, InspectionState, RenderStats } from '../types/viewer';
import { THREE, disposeObject, entity, text, listen } from './runtime';
import { objectIsVisible } from './cad/PartRenderer';

function button(parent: Entity, label: string, action: string, x: number, y: number, width = 0.7): void {
  const element = entity({
    class: 'vr-interactable', position: `${x} ${y} 0.012`,
    geometry: `primitive: plane; width: ${width}; height: 0.15`,
    material: 'color: #21374b; shader: flat; side: double',
    'robo-ui-button': `action: ${action}`,
  }, parent);
  const caption = text(element, label, '0 0.016 0.008', width * 0.9);
  caption.setAttribute('text', { align: 'center', anchor: 'center', baseline: 'center', wrapCount: 22 });
  const guardRaycast = () => {
    const mesh = element.getObject3D('mesh');
    if (!mesh) return;
    const original = mesh.raycast;
    mesh.raycast = function (ray, hits) { if (objectIsVisible(this)) original.call(this, ray, hits); };
  };
  if (element.getObject3D('mesh')) guardRaycast();
  else listen(element, 'object3dset', guardRaycast, { once: true });
}

export class VRDiagnosticPanel {
  readonly root: Entity;
  private readonly heading: Entity;
  private readonly body: Entity;
  private readonly status: Entity;
  private readonly actions: Entity;
  private readonly faults: Entity;
  private readonly performance: Entity;
  private readonly viewStatus: Entity;
  private tab: 'fault' | 'checks' | 'evidence' = 'fault';
  private renderDetail: () => void = () => {};
  private listKey = '';

  constructor(scene: Entity) {
    this.root = entity({ position: '1.65 1.42 -2.05', rotation: '0 -25 0', visible: 'false' }, scene);
    entity({ geometry: 'primitive: plane; width: 1.65; height: 2.3',
      material: 'color: #111f2e; shader: flat; side: double' }, this.root);
    text(this.root, 'RoboDiag VR  /  Demo diagnostics', '-0.73 1.04 0.014', 1.5, '#80c6e5');
    this.status = text(this.root, 'Connecting to backend...', '-0.73 0.92 0.014', 1.5);
    this.heading = text(this.root, 'Select a robot component', '-0.73 0.79 0.014', 1.5);
    this.heading.setAttribute('text', 'wrapCount', 32);
    for (const [label, action, x] of [['Overview', 'fault', -0.49], ['Checks', 'checks', 0], ['Evidence', 'evidence', 0.49]] satisfies [string, string, number][]) {
      button(this.root, label, `panel:${action}`, x, 0.59, 0.46);
    }
    this.body = text(this.root, 'Point a controller at the robot and press its trigger.', '-0.73 0.43 0.014', 1.5);
    this.performance = text(this.root, 'Measuring render loop...', '-0.73 -0.73 0.014', 1.5, '#8da7bd');
    this.faults = entity({}, this.root);
    this.actions = entity({}, this.root);
    button(this.root, 'Reset view', 'reset-view', -0.38, -0.88);
    button(this.root, 'Clear faults', 'clear-faults', 0.38, -0.88);
    button(this.root, 'Exit VR', 'exit-vr', 0, -1.06, 1.45);

    const transforms = entity({ position: '-1.4 1.42 -1.95', rotation: '0 25 0', visible: 'true' }, this.root);
    // This independent workspace panel is attached to the scene, not the diagnostic panel transform.
    scene.append(transforms);
    transforms.setAttribute('visible', false);
    entity({ geometry: 'primitive: plane; width: 1.25; height: 2.3',
      material: 'color: #111f2e; shader: flat; side: double' }, transforms);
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
  }

  private readonly transformPanel: Entity;

  setPerformance(stats: RenderStats): void {
    this.performance.setAttribute('text', 'value', `${stats.fps} render FPS  /  ${stats.calls} draws  /  ${(stats.triangles / 1e6).toFixed(2)}M triangles`);
  }
  setInspection(state: InspectionState): void {
    this.viewStatus.setAttribute('text', 'value', state.isolated ? 'Selection isolated. B shows all parts.'
      : state.hiddenMeshes ? 'Parts hidden. B restores the robot.' : 'All original parts visible. Y resets view.');
  }
  setTab(tab: string): void {
    if (tab !== 'fault' && tab !== 'checks' && tab !== 'evidence') return;
    this.tab = tab; this.renderDetail();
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

  update(report: DiagnosticReport | null, selection: SelectedObject | null,
    components: RobotComponent[], scenarios: DemoScenario[], connection: ConnectionState, busy: boolean): void {
    const component = components.find(candidate => candidate.id === selection?.componentId);
    const finding = selection ? report?.findings.find(candidate => candidate.component_id === selection.componentId)
      : report?.findings[0];
    this.status.setAttribute('text', 'value', connection === 'connecting' ? 'Connecting to diagnostic server...'
      : connection === 'disconnected' ? 'Backend offline. Any displayed report is stale.'
      : `${busy ? 'Updating demo...' : 'Demo data only'}  |  ${report?.status ?? 'connecting'}  |  ${report?.findings.length ?? 0} faults`);
    this.status.setAttribute('text', 'color', connection === 'connected' ? '#e8b862' : '#f16d73');
    this.heading.setAttribute('text', 'value', component?.name ?? selection?.name ?? finding?.title
      ?? (report ? 'Robot healthy' : 'Waiting for diagnostics'));
    this.renderDetail = () => {
      const content = finding ? this.tab === 'checks'
        ? ['Recommended checks', ...finding.recommended_checks.map((check, index) => `${index + 1}. ${check}`)].join('\n\n')
        : this.tab === 'evidence' ? ['Simulated evidence', ...finding.evidence.map(value => `- ${value}`)].join('\n\n')
        : [`${finding.severity.toUpperCase()}  /  ${finding.timestamp_seconds.toFixed(1)}s in simulated log`, finding.title, finding.description,
          'Select Checks for troubleshooting steps.'].join('\n\n')
        : selection ? `${selection.meshCount} original surfaces selected.\n\n${component?.description ?? 'No diagnostic role assigned. Assign this part using Team component setup on the webpage.'}\n\nUse Isolate to inspect the part or Hide part to reach components behind it.`
          : report ? 'No simulated faults.\n\nPoint at a robot part and press a trigger.\n\nHold one grip to move the model. Hold both grips to resize and turn it.\n\nChoose a demo on the left panel.'
            : 'No diagnostic report received. Reconnect the backend to use demo scenarios.';
      this.body.setAttribute('text', 'value', content);
      this.body.setAttribute('text', 'wrapCount', 48);
    };
    this.renderDetail();
    const key = JSON.stringify([scenarios.map(scenario => [scenario.id, scenario.name]), report?.findings.map(fault => [fault.id, fault.severity])]);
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
    report?.findings.slice(0, 2).forEach((fault, index) => {
      button(this.faults, `Inspect ${fault.severity} fault`, `fault:${fault.id}`, 0, -0.43 - index * 0.18, 1.45);
    });
  }
}
