import type { Entity } from 'aframe';
import type { Box3, Vector3 } from 'three';
import CameraControls from 'camera-controls';
import { THREE } from './runtime';

CameraControls.install({ THREE });

export class DesktopOrbit {
  private readonly abort = new AbortController();
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private moved = false;
  private readonly reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  // Control the entity's pose. The XR camera stays at its local origin so desktop
  // offsets cannot leak into a physical headset pose.
  private readonly controlCamera = new THREE.PerspectiveCamera(45, 1, 0.02, 80);
  private readonly controls: CameraControls;
  private readonly target = new THREE.Vector3();
  private readonly position = new THREE.Vector3();
  private context: { position: Vector3; target: Vector3 } | null = null;

  constructor(private camera: Entity, private canvas: HTMLCanvasElement,
    private enabled: () => boolean, onPick: (x: number, y: number) => void) {
    const signal = this.abort.signal;
    // Capture before CameraControls handles the same gestures. Dragging, pinching,
    // cancellation, or releasing outside the canvas must never select a part.
    canvas.addEventListener('pointerdown', event => {
      if (!this.enabled() || event.button !== 0) return;
      if (!this.pointers.size) this.moved = false;
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (this.pointers.size > 1) this.moved = true;
    }, { signal, capture: true });
    window.addEventListener('pointermove', event => {
      const start = this.pointers.get(event.pointerId);
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) this.moved = true;
    }, { signal, capture: true });
    window.addEventListener('pointerup', event => {
      const start = this.pointers.get(event.pointerId);
      const bounds = canvas.getBoundingClientRect();
      if (start && !this.moved && this.pointers.size === 1 && this.enabled()
        && Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 5
        && event.clientX >= bounds.left && event.clientX <= bounds.right
        && event.clientY >= bounds.top && event.clientY <= bounds.bottom) onPick(event.clientX, event.clientY);
      this.pointers.delete(event.pointerId);
    }, { signal, capture: true });
    const cancel = (event: PointerEvent) => { this.pointers.delete(event.pointerId); this.moved = true; };
    canvas.addEventListener('pointercancel', cancel, { signal });
    canvas.addEventListener('lostpointercapture', cancel, { signal });
    canvas.addEventListener('contextmenu', event => event.preventDefault(), { signal });
    this.controls = new CameraControls(this.controlCamera, canvas);
    this.controls.minDistance = 0.45; this.controls.maxDistance = 12;
    this.controls.minPolarAngle = 0.08; this.controls.maxPolarAngle = Math.PI / 2 - 0.025;
    this.controls.dollySpeed = 0.8;
    const motion = () => {
      this.controls.smoothTime = this.reducedMotion.matches ? 0 : 0.14;
      this.controls.draggingSmoothTime = this.reducedMotion.matches ? 0 : 0.045;
      if (this.reducedMotion.matches) this.controls.stop();
    };
    this.reducedMotion.addEventListener('change', motion, { signal }); motion();
    this.reset();
  }

  /** Moves glide unless the person asked for less motion. A first pose or a new model is placed at once. */
  private get glide(): boolean { return !this.reducedMotion.matches; }

  zoom(factor: number): void {
    void this.controls.dollyTo(THREE.MathUtils.clamp(this.controls.distance * factor, this.controls.minDistance, 12), this.glide);
    this.update(0);
  }
  focus(center: Vector3, radius: number): void {
    this.controls.getPosition(this.position); this.controls.getTarget(this.target);
    this.position.sub(this.target).normalize().multiplyScalar(THREE.MathUtils.clamp(radius, this.controls.minDistance, 8)).add(center);
    void this.controls.setLookAt(this.position.x, this.position.y, this.position.z, center.x, center.y, center.z, this.glide);
    this.update(0);
  }
  /** Frame the whole robot. `radius` is the robot's bounding sphere, so it fits any window shape. */
  reset(center = new THREE.Vector3(0, 0.85, -2.25), { radius = 1.5, animate = false } = {}): void {
    this.context = null; this.controls.minDistance = 0.45;
    if (!animate) this.controls.stop();
    this.controlCamera.aspect = Math.max(this.canvas.clientWidth, 1) / Math.max(this.canvas.clientHeight, 1);
    this.controlCamera.updateProjectionMatrix();
    const fit = this.controls.getDistanceToFitSphere(radius) * 1.08;
    this.setPose(center, THREE.MathUtils.clamp(fit, 1.5, 10), 0.65, 0.5, animate && this.glide);
  }
  get inspectingPart(): boolean { return this.context !== null; }
  inspect(box: Box3): void {
    if (!this.enabled() || box.isEmpty()) return;
    if (!this.context) this.context = {
      position: this.controls.getPosition(new THREE.Vector3()), target: this.controls.getTarget(new THREE.Vector3()),
    };
    this.controls.minDistance = 0.12;
    const size = box.getSize(new THREE.Vector3());
    // A bounding sphere fits at the current orientation, including long thin parts.
    const diameter = size.length();
    this.focus(box.getCenter(new THREE.Vector3()), Math.max(0.12,
      this.controls.getDistanceToFitBox(diameter, diameter, diameter) * 1.15));
  }
  restoreContext(): void {
    if (!this.context) return;
    const { position, target } = this.context; this.context = null; this.controls.minDistance = 0.45;
    void this.controls.setLookAt(position.x, position.y, position.z, target.x, target.y, target.z, this.glide);
    this.update(0);
  }
  view(view: 'front' | 'top' | 'perspective'): void {
    this.controls.getTarget(this.target);
    this.setPose(this.target, this.controls.distance, view === 'perspective' ? 0.65 : 0,
      view === 'top' ? 1.45 : view === 'front' ? 0.1 : 0.5, this.glide);
  }
  private setPose(target: Vector3, radius: number, yaw: number, pitch: number, animate = false): void {
    void this.controls.setLookAt(target.x + radius * Math.cos(pitch) * Math.sin(yaw),
      target.y + radius * Math.sin(pitch), target.z + radius * Math.cos(pitch) * Math.cos(yaw),
      target.x, target.y, target.z, animate);
    this.update(0);
  }
  update(delta: number): void {
    this.controls.enabled = this.enabled();
    if (!this.controls.enabled) { this.pointers.clear(); return; }
    this.controlCamera.aspect = Math.max(this.canvas.clientWidth, 1) / Math.max(this.canvas.clientHeight, 1);
    this.controlCamera.updateProjectionMatrix();
    this.controls.update(Math.min(delta, 0.1));
    this.camera.object3D.position.copy(this.controlCamera.position);
    this.camera.object3D.quaternion.copy(this.controlCamera.quaternion);
    this.camera.object3D.updateMatrixWorld(true);
  }
  dispose(): void { this.abort.abort(); this.pointers.clear(); this.controls.dispose(); }
}
