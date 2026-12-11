import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { PartRenderer, objectIsVisible, type VisualState } from '../src/aframe/cad/PartRenderer';

function fixture() {
  const root = new THREE.Group();
  const material = new THREE.MeshStandardMaterial({ color: '#718ca0' });
  const meshes: THREE.Mesh[] = [];
  const owners = new Map<THREE.Object3D, THREE.Object3D>();
  for (const name of ['Motor A', 'Motor B']) {
    const part = new THREE.Group(); part.name = name; part.userData.roboCADNode = true; root.add(part);
    for (let i = 0; i < 4; i++) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([i, 0, 0, i + 0.5, 0, 0, i, 0.5, 0]), 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
      geometry.setIndex([0, 1, 2]);
      const mesh = new THREE.Mesh(geometry, material); mesh.userData.roboCADPrimitive = true;
      part.add(mesh); meshes.push(mesh); owners.set(mesh, part);
    }
  }
  return { root, material, meshes, owners };
}

describe('original CAD rendering', () => {
  it('highlights only selected surfaces, including a per-face selection within a faulted part', () => {
    const { meshes, owners } = fixture();
    const renderer = new PartRenderer(THREE, meshes, owners);
    const selected = new Set(meshes.slice(0, 4));
    const states = new Map<THREE.Mesh, VisualState>(meshes.map(mesh => [mesh, selected.has(mesh) ? 'selected' : 'critical']));
    renderer.update(states, null, new Set(), () => {});
    expect(renderer.selectionTargets(selected)).toEqual([renderer.proxies()[0]]);
    const face = meshes[0]; if (!face) throw new Error('Missing selected face');
    renderer.update(new Map(meshes.map(mesh => [mesh, mesh === face ? 'selected' : 'critical'])), null, new Set(), () => {});
    expect(renderer.selectionTargets(new Set([face]))).toEqual([face]);
    renderer.update(states, new Set(meshes.slice(4)), new Set(), () => {});
    expect(renderer.selectionTargets(selected)).toEqual([]); renderer.dispose();
  });
  it('preserves every original vertex, index, normal, node, transform, and material while reducing draws within each part', () => {
    const { root, meshes, owners, material } = fixture();
    const part = root.children[0]; if (!part) throw new Error('Missing fixture part');
    part.position.set(2, 3, 4); part.rotation.y = 0.7;
    const sourceAttributes = meshes.map(mesh => Array.from(mesh.geometry.getAttribute('position').array));
    const renderer = new PartRenderer(THREE, meshes, owners);
    renderer.update(new Map(), null, new Set(), () => {});
    expect(renderer.pickTargets()).toHaveLength(2);
    expect(renderer.parts.size).toBe(2);
    expect(renderer.proxies().every(proxy => renderer.sourceObject(proxy) === proxy.parent)).toBe(true);
    expect(renderer.proxies().every(proxy => proxy.material === material)).toBe(true);
    const merged = renderer.proxies()[0]; if (!merged) throw new Error('Missing render proxy');
    expect(Array.from(merged.geometry.getAttribute('position').array)).toEqual(sourceAttributes.slice(0, 4).flat());
    expect(Array.from(merged.geometry.index?.array ?? [])).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(renderer.proxies().reduce((total, proxy) => total + (proxy.geometry.index?.count ?? 0) / 3, 0)).toBe(8);
    expect(meshes.every(mesh => mesh.parent === owners.get(mesh))).toBe(true);
    expect(part.position.toArray()).toEqual([2, 3, 4]); expect(part.rotation.y).toBe(0.7);
    renderer.dispose();
    expect(meshes.every(mesh => mesh.visible && mesh.material === material)).toBe(true);
    expect(meshes.map(mesh => Array.from(mesh.geometry.getAttribute('position').array))).toEqual(sourceAttributes);
  });

  it('picks a render surface back to its original CAD node', () => {
    const { root, meshes, owners } = fixture();
    const renderer = new PartRenderer(THREE, meshes, owners);
    renderer.update(new Map(), null, new Set(), () => {}); root.updateMatrixWorld(true);
    const ray = new THREE.Raycaster(new THREE.Vector3(0.1, 0.1, 2), new THREE.Vector3(0, 0, -1));
    const hit = ray.intersectObjects(renderer.pickTargets(), false)[0];
    expect(hit).toBeDefined();
    if (!hit) throw new Error('No CAD intersection');
    expect(renderer.sourceObject(hit.object)).toBe(root.children[0]);
    renderer.dispose();
  });

  it('falls back to original faces for per-face mappings and restores batching after faults clear', () => {
    const { meshes, owners } = fixture();
    const renderer = new PartRenderer(THREE, meshes, owners);
    const first = meshes[0]; if (!first) throw new Error('Missing face');
    const states = new Map<THREE.Mesh, VisualState>([[first, 'critical']]);
    renderer.update(states, null, new Set(), () => {});
    expect(renderer.pickTargets()).toHaveLength(5);
    expect(first.visible).toBe(true);
    renderer.update(new Map(), null, new Set(), () => {});
    expect(renderer.pickTargets()).toHaveLength(2);
    expect(first.visible).toBe(false);
    renderer.dispose();
  });

  it('isolates or hides exact source faces and excludes invisible ancestors from ray targets', () => {
    const { root, meshes, owners } = fixture();
    const renderer = new PartRenderer(THREE, meshes, owners);
    renderer.update(new Map(), new Set(meshes.slice(0, 4)), new Set(), () => {});
    expect(renderer.pickTargets()).toHaveLength(1);
    root.visible = false;
    expect(renderer.pickTargets()).toHaveLength(0); expect(objectIsVisible(meshes[0] ?? root)).toBe(false);
    root.visible = true;
    renderer.update(new Map(), null, new Set(meshes.slice(0, 4)), () => {});
    expect(renderer.pickTargets()).toHaveLength(1);
    renderer.dispose();
  });

  it('retains original rendering when batching is disabled, a node is a CAD part, or attributes need special handling', () => {
    const { meshes, owners } = fixture();
    const disabled = new PartRenderer(THREE, meshes, owners, false);
    disabled.update(new Map(), null, new Set(), () => {});
    expect(disabled.pickTargets()).toHaveLength(8); disabled.dispose();
    for (const mesh of meshes) mesh.userData.roboCADNode = true;
    const separateParts = new PartRenderer(THREE, meshes, owners);
    separateParts.update(new Map(), null, new Set(), () => {});
    expect(separateParts.pickTargets()).toHaveLength(8); separateParts.dispose();
    for (const mesh of meshes) {
      delete mesh.userData.roboCADNode;
      mesh.geometry.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(9), 3, true));
    }
    const special = new PartRenderer(THREE, meshes, owners);
    special.update(new Map(), null, new Set(), () => {});
    expect(special.pickTargets()).toHaveLength(8); special.dispose();
  });

  it('preserves authored matrices when automatic local matrix updates are disabled', () => {
    const { meshes, owners } = fixture();
    const first = meshes[0]; if (!first) throw new Error('Missing source face');
    first.matrixAutoUpdate = false;
    first.matrix.makeTranslation(8, 2, -3);
    const matrix = first.matrix.clone();
    const renderer = new PartRenderer(THREE, meshes, owners);
    renderer.update(new Map(), null, new Set(), () => {});
    expect(first.matrix.equals(matrix)).toBe(true);
    expect(first.visible).toBe(true);
    expect(renderer.pickTargets()).toContain(first);
    renderer.dispose();
  });

  it('keeps instanced surfaces on their original render path without dropping instances', () => {
    const { root, meshes, owners } = fixture();
    const instanced: THREE.Mesh[] = [];
    for (const mesh of meshes) {
      const owner = owners.get(mesh); if (!owner) throw new Error('Missing CAD owner');
      const replacement = new THREE.InstancedMesh(mesh.geometry, mesh.material, 3);
      replacement.setMatrixAt(1, new THREE.Matrix4().makeTranslation(10, 0, 0));
      replacement.setMatrixAt(2, new THREE.Matrix4().makeTranslation(20, 0, 0));
      mesh.removeFromParent(); owner.add(replacement); owners.set(replacement, owner);
      instanced.push(replacement);
    }
    const renderer = new PartRenderer(THREE, instanced, owners);
    renderer.update(new Map(), null, new Set(), () => {}); root.updateMatrixWorld(true);
    expect(renderer.proxies()).toHaveLength(0);
    expect(renderer.pickTargets()).toEqual(instanced);
    const ray = new THREE.Raycaster(new THREE.Vector3(20.1, 0.1, 2), new THREE.Vector3(0, 0, -1));
    expect(ray.intersectObjects(renderer.pickTargets(), false).some(hit => hit.instanceId === 2)).toBe(true);
    renderer.dispose();
  });

  it('preserves per-surface render layers, culling, order, and callbacks', () => {
    const { meshes, owners } = fixture();
    meshes.forEach((mesh, index) => {
      if (index % 4 === 0) mesh.layers.set(2);
      if (index % 4 === 1) mesh.frustumCulled = false;
      if (index % 4 === 2) mesh.renderOrder = 4;
      if (index % 4 === 3) mesh.onBeforeRender = () => {};
    });
    const renderer = new PartRenderer(THREE, meshes, owners);
    renderer.update(new Map(), null, new Set(), () => {});
    expect(renderer.proxies()).toHaveLength(0);
    expect(renderer.pickTargets()).toEqual(meshes);
    renderer.dispose();
  });
});
