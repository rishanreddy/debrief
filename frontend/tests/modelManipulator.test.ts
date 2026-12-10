import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ModelManipulator } from '../src/aframe/vr/ModelManipulator';

function fixture() {
  const scene = new THREE.Scene(); const model = new THREE.Group();
  const left = new THREE.Object3D(); const right = new THREE.Object3D(); const camera = new THREE.PerspectiveCamera();
  model.position.set(0, 0.5, -2.25); left.position.set(-0.3, 1, -1.7); right.position.set(0.3, 1, -1.7);
  camera.position.set(0, 1.6, 0); scene.add(model, left, right, camera);
  const manipulator = new ModelManipulator(THREE, model, left, right, () => true);
  return { model, left, right, camera, manipulator };
}

describe('Quest model manipulation', () => {
  it('moves the model with either grip while leaving the headset camera untouched', () => {
    for (const hand of ['left', 'right'] satisfies ('left' | 'right')[]) {
      const { model, left, right, camera, manipulator } = fixture();
      manipulator.grip(hand, true);
      const controller = hand === 'left' ? left : right;
      controller.position.add(new THREE.Vector3(0.2, 0.1, -0.3)); manipulator.tick();
      expect(model.position.x).toBeCloseTo(0.2); expect(model.position.y).toBeCloseTo(0.6); expect(model.position.z).toBeCloseTo(-2.55);
      expect(camera.position.toArray()).toEqual([0, 1.6, 0]);
    }
  });
  it('scales proportionally, turns around the grip midpoint, and bounds model size', () => {
    const { model, left, right, manipulator } = fixture();
    manipulator.grip('left', true); manipulator.grip('right', true);
    left.position.set(0, 1, -2.3); right.position.set(0, 1, -1.1); manipulator.tick();
    expect(model.scale.toArray()).toEqual([1.8, 1.8, 1.8]); expect(Math.abs(model.rotation.y)).toBeCloseTo(Math.PI / 2);
    expect(model.position.z).toBeGreaterThanOrEqual(-5); expect(model.position.z).toBeLessThanOrEqual(-0.6);
  });
  it('rebases without jumping when the second grip releases and cancels tracking cleanly', () => {
    const { model, left, right, manipulator } = fixture();
    manipulator.grip('left', true); manipulator.grip('right', true);
    left.position.x -= 0.1; right.position.x += 0.1; manipulator.tick();
    const position = model.position.clone();
    manipulator.grip('right', false); manipulator.tick(); expect(model.position.toArray()).toEqual(position.toArray());
    manipulator.cancel(); left.position.x += 1; manipulator.tick(); expect(model.position.toArray()).toEqual(position.toArray());
  });
});
