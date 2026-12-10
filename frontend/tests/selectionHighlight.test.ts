import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { meshBounds, SelectionHighlight } from '../src/aframe/SelectionHighlight';

describe('selected CAD shape', () => {
  it('uses exact geometry, follows nested transforms, and releases only its own resources', () => {
    const root = new THREE.Group(); const assembly = new THREE.Group(); root.add(assembly);
    const geometry = new THREE.BoxGeometry(1, 2, 3);
    const material = new THREE.MeshStandardMaterial({ color: '#607080' });
    const source = new THREE.Mesh(geometry, material); assembly.add(source);
    assembly.position.set(2, 3, 4); source.rotation.z = 0.4;
    const positions = Array.from(geometry.getAttribute('position').array);
    let sourceDisposed = 0;
    geometry.addEventListener('dispose', () => sourceDisposed++);
    material.addEventListener('dispose', () => sourceDisposed++);
    const highlight = new SelectionHighlight(THREE, '#69c7f1'); root.add(highlight.group);
    highlight.set([source]); root.updateMatrixWorld(true);
    const ghost = highlight.group.children.find(object => object instanceof THREE.Mesh);
    const edges = highlight.group.children.find(object => object instanceof THREE.LineSegments);
    if (!(ghost instanceof THREE.Mesh) || !(edges instanceof THREE.LineSegments)) throw new Error('No shape overlay');
    expect(ghost.geometry).toBe(geometry);
    expect(ghost.material.depthTest).toBe(false); expect(ghost.material.depthWrite).toBe(false);
    expect(edges.geometry).not.toBe(geometry); expect(edges.material.depthTest).toBe(false);
    expect(ghost.matrixWorld.elements).toEqual(source.matrixWorld.elements);
    const hits: THREE.Intersection[] = []; ghost.raycast(new THREE.Raycaster(), hits); expect(hits).toEqual([]);
    assembly.position.y = 6; root.position.x = -1;
    highlight.update(); root.updateMatrixWorld(true);
    expect(ghost.matrixWorld.elements).toEqual(source.matrixWorld.elements);
    highlight.set([source]); expect(highlight.group.children[0]).toBe(ghost);
    highlight.setSeeThrough(false); expect(ghost.visible).toBe(false); expect(edges.visible).toBe(true);
    highlight.setSeeThrough(true); expect(ghost.visible).toBe(true);
    let edgeDisposed = 0; edges.geometry.addEventListener('dispose', () => edgeDisposed++);
    highlight.clear(); highlight.dispose();
    expect(edgeDisposed).toBe(1); expect(sourceDisposed).toBe(0);
    expect(source.material).toBe(material); expect(source.parent).toBe(assembly);
    expect(Array.from(geometry.getAttribute('position').array)).toEqual(positions);
  });

  it('retains every instance and includes instance offsets in camera and label bounds', () => {
    const root = new THREE.Group();
    const source = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(), 2);
    source.setMatrixAt(0, new THREE.Matrix4().makeTranslation(-4, 0, 0));
    source.setMatrixAt(1, new THREE.Matrix4().makeTranslation(5, 0, 0));
    source.position.set(1, 2, 3); root.add(source);
    const bounds = meshBounds(THREE, [source]);
    expect(bounds.min.toArray()).toEqual([-3.5, 1.5, 2.5]);
    expect(bounds.max.toArray()).toEqual([6.5, 2.5, 3.5]);
    const highlight = new SelectionHighlight(THREE, '#69c7f1'); root.add(highlight.group); highlight.set([source]);
    const ghost = highlight.group.children[0];
    if (!(ghost instanceof THREE.InstancedMesh)) throw new Error('Instances were lost');
    expect(ghost.count).toBe(2); expect(ghost.instanceMatrix).not.toBe(source.instanceMatrix);
    expect(Array.from(ghost.instanceMatrix.array)).toEqual(Array.from(source.instanceMatrix.array));
    source.setMatrixAt(1, new THREE.Matrix4().makeTranslation(8, 0, 0)); highlight.update();
    expect(Array.from(ghost.instanceMatrix.array)).toEqual(Array.from(source.instanceMatrix.array));
    let disposed = 0; ghost.addEventListener('dispose', () => disposed++);
    highlight.dispose(); expect(disposed).toBe(1); expect(source.count).toBe(2);
  });

  it('follows the original morph pose without flattening it into a static mesh', () => {
    const geometry = new THREE.BoxGeometry();
    geometry.morphAttributes.position = [geometry.getAttribute('position').clone()];
    const source = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
    const highlight = new SelectionHighlight(THREE, '#69c7f1'); highlight.set([source]);
    const ghost = highlight.group.children[0];
    if (!(ghost instanceof THREE.Mesh) || !source.morphTargetInfluences) throw new Error('Missing morph fixture');
    source.morphTargetInfluences[0] = 0.75; highlight.update();
    expect(ghost.geometry).toBe(geometry); expect(ghost.morphTargetInfluences?.[0]).toBe(0.75);
    expect(highlight.group.children).toHaveLength(1); highlight.dispose();
  });

  it('bounds edge extraction while retaining full geometry for a large selection', () => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(100_001 * 9), 3));
    const source = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
    const highlight = new SelectionHighlight(THREE, '#69c7f1'); highlight.set([source]);
    const ghost = highlight.group.children[0];
    if (!(ghost instanceof THREE.Mesh)) throw new Error('Missing full selection');
    expect(ghost.geometry).toBe(geometry); expect(highlight.group.children).toHaveLength(1);
    highlight.dispose();
  });
});
