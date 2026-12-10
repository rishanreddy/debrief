import type { Object3D, Vector3 } from 'three';

type Hand = 'left' | 'right';
type Engine = Pick<typeof import('three'), 'Vector3' | 'MathUtils'>;
type Drag = { kind: 'idle' }
  | { kind: 'one'; hand: Hand; handStart: Vector3; position: Vector3 }
  | { kind: 'two'; center: Vector3; position: Vector3; distance: number; angle: number; scale: number; yaw: number };

/** Moves the model only. No headset/camera motion or per-frame scene traversal. */
export class ModelManipulator {
  private readonly held = new Set<Hand>();
  private drag: Drag = { kind: 'idle' };
  private readonly leftPosition: Vector3;
  private readonly rightPosition: Vector3;
  private readonly center: Vector3;
  private readonly offset: Vector3;
  private readonly up: Vector3;

  constructor(private engine: Engine, private model: Object3D, private left: Object3D,
    private right: Object3D, private enabled: () => boolean) {
    this.leftPosition = new engine.Vector3(); this.rightPosition = new engine.Vector3();
    this.center = new engine.Vector3(); this.offset = new engine.Vector3(); this.up = new engine.Vector3(0, 1, 0);
  }
  private positions(): void {
    this.left.getWorldPosition(this.leftPosition); this.right.getWorldPosition(this.rightPosition);
    this.model.parent?.worldToLocal(this.leftPosition); this.model.parent?.worldToLocal(this.rightPosition);
    this.center.copy(this.leftPosition).add(this.rightPosition).multiplyScalar(0.5);
  }
  grip(hand: Hand, down: boolean): void {
    if (!this.enabled()) { this.cancel(); return; }
    if (down) this.held.add(hand); else this.held.delete(hand);
    this.positions();
    if (this.held.size === 2) this.drag = { kind: 'two', center: this.center.clone(), position: this.model.position.clone(),
      distance: Math.max(this.leftPosition.distanceTo(this.rightPosition), 0.1),
      angle: Math.atan2(this.rightPosition.z - this.leftPosition.z, this.rightPosition.x - this.leftPosition.x),
      scale: this.model.scale.x, yaw: this.model.rotation.y };
    else {
      const active = this.held.values().next().value;
      this.drag = active ? { kind: 'one', hand: active, handStart: (active === 'left' ? this.leftPosition : this.rightPosition).clone(),
        position: this.model.position.clone() } : { kind: 'idle' };
    }
  }
  tick(): void {
    if (!this.enabled()) { this.cancel(); return; }
    if (this.drag.kind === 'idle') return;
    this.positions();
    if (this.drag.kind === 'one') {
      const current = this.drag.hand === 'left' ? this.leftPosition : this.rightPosition;
      this.model.position.copy(this.drag.position).add(this.offset.copy(current).sub(this.drag.handStart));
    } else {
      const scale = this.engine.MathUtils.clamp(this.drag.scale * this.leftPosition.distanceTo(this.rightPosition) / this.drag.distance, 0.35, 1.8);
      const angle = Math.atan2(this.rightPosition.z - this.leftPosition.z, this.rightPosition.x - this.leftPosition.x);
      const delta = Math.atan2(Math.sin(this.drag.angle - angle), Math.cos(this.drag.angle - angle));
      this.offset.copy(this.drag.position).sub(this.drag.center).multiplyScalar(scale / this.drag.scale).applyAxisAngle(this.up, delta);
      this.model.position.copy(this.center).add(this.offset);
      this.model.scale.setScalar(scale); this.model.rotation.y = this.drag.yaw + delta;
    }
    this.model.position.x = this.engine.MathUtils.clamp(this.model.position.x, -4, 4);
    this.model.position.y = this.engine.MathUtils.clamp(this.model.position.y, 0.05, 2.5);
    this.model.position.z = this.engine.MathUtils.clamp(this.model.position.z, -5, -0.6);
  }
  cancel(): void { this.held.clear(); this.drag = { kind: 'idle' }; }
}
