import type { Entity } from 'aframe';
import type { Vector3 } from 'three';
import { THREE } from './runtime';

export class DesktopOrbit {
  private readonly abort = new AbortController();
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private start = { x: 0, y: 0 };
  private moved = false;
  private pinchDistance = 0;
  private yaw = 0.65;
  private pitch = 0.5;
  private radius = 4.1;
  readonly target = new THREE.Vector3(0, 0.85, -2.25);

  constructor(private camera: Entity, canvas: HTMLCanvasElement,
    private enabled: () => boolean, onPick: (x: number, y: number) => void) {
    const signal = this.abort.signal;
    canvas.addEventListener('pointerdown', event => {
      if (!this.enabled() || event.button !== 0) return;
      canvas.setPointerCapture(event.pointerId);
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      this.start = { x: event.clientX, y: event.clientY }; this.moved = false;
      this.pinchDistance = this.distance();
    }, { signal });
    canvas.addEventListener('pointermove', event => {
      const previous = this.pointers.get(event.pointerId);
      if (!previous || !this.enabled()) return;
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (Math.hypot(event.clientX - this.start.x, event.clientY - this.start.y) > 5) this.moved = true;
      if (this.pointers.size === 2) {
        const distance = this.distance();
        if (this.pinchDistance > 0) this.zoom(this.pinchDistance / Math.max(distance, 1));
        this.pinchDistance = distance; this.moved = true;
      } else {
        this.yaw -= (event.clientX - previous.x) * 0.007;
        this.pitch = THREE.MathUtils.clamp(this.pitch + (event.clientY - previous.y) * 0.007, 0.05, 1.45);
        this.update();
      }
    }, { signal });
    canvas.addEventListener('pointerup', event => {
      if (!this.pointers.has(event.pointerId)) return;
      if (!this.moved && this.pointers.size === 1 && this.enabled()) onPick(event.clientX, event.clientY);
      this.pointers.delete(event.pointerId); this.pinchDistance = 0;
    }, { signal });
    canvas.addEventListener('pointercancel', event => this.pointers.delete(event.pointerId), { signal });
    canvas.addEventListener('wheel', event => {
      if (!this.enabled()) return;
      event.preventDefault(); this.zoom(Math.exp(event.deltaY * 0.001));
    }, { signal, passive: false });
    canvas.addEventListener('contextmenu', event => event.preventDefault(), { signal });
    this.update();
  }

  private distance(): number {
    const [first, second] = [...this.pointers.values()];
    return first && second ? Math.hypot(first.x - second.x, first.y - second.y) : 0;
  }
  zoom(factor: number): void { this.radius = THREE.MathUtils.clamp(this.radius * factor, 0.45, 12); this.update(); }
  focus(center: Vector3, radius: number): void {
    this.target.copy(center); this.radius = THREE.MathUtils.clamp(radius, 0.55, 8); this.update();
  }
  reset(center = new THREE.Vector3(0, 0.85, -2.25)): void {
    this.target.copy(center); this.yaw = 0.65; this.pitch = 0.5; this.radius = 4.1; this.update();
  }
  view(view: 'front' | 'top' | 'perspective'): void {
    this.yaw = view === 'perspective' ? 0.65 : 0;
    this.pitch = view === 'top' ? 1.45 : view === 'front' ? 0.1 : 0.5;
    this.update();
  }
  update(): void {
    if (!this.enabled()) return;
    const position = this.camera.object3D.position;
    position.set(
      this.target.x + this.radius * Math.cos(this.pitch) * Math.sin(this.yaw),
      this.target.y + this.radius * Math.sin(this.pitch),
      this.target.z + this.radius * Math.cos(this.pitch) * Math.cos(this.yaw),
    );
    const matrix = new THREE.Matrix4().lookAt(position, this.target, new THREE.Vector3(0, 1, 0));
    this.camera.object3D.quaternion.setFromRotationMatrix(matrix);
    this.camera.object3D.updateMatrixWorld(true);
  }
  dispose(): void { this.abort.abort(); this.pointers.clear(); }
}
