import type { Box3, BufferGeometry, Group, Mesh, MeshBasicMaterial, Object3D } from 'three';

type Engine = Pick<typeof import('three'), 'Box3' | 'Matrix4' | 'Group' | 'MeshBasicMaterial' | 'LineBasicMaterial'
  | 'EdgesGeometry' | 'LineSegments' | 'InstancedMesh' | 'SkinnedMesh' | 'DoubleSide'>;

/** World bounds of the rendered instances, rather than just the base geometry. */
export function meshBounds(engine: Engine, meshes: Mesh[]): Box3 {
  const box = new engine.Box3();
  for (const mesh of meshes) {
    mesh.updateWorldMatrix(true, false);
    if (mesh instanceof engine.InstancedMesh || mesh instanceof engine.SkinnedMesh) {
      mesh.computeBoundingBox();
      if (mesh.boundingBox) box.union(mesh.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
    } else {
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      if (mesh.geometry.boundingBox) box.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
    }
  }
  return box;
}

/** Temporary, non-pickable overlays. Source geometry and materials are never owned here. */
export class SelectionHighlight {
  readonly group: Group;
  private readonly fill: MeshBasicMaterial;
  private readonly edges;
  private readonly derived = new Map<BufferGeometry, BufferGeometry>();
  private readonly copies: { source: Mesh; ghost: Mesh; lines: Object3D | null }[] = [];
  private readonly inverse;
  private seeThrough = true;

  constructor(private engine: Engine, color: string) {
    this.group = new engine.Group(); this.group.name = 'Debrief selected part';
    this.fill = new engine.MeshBasicMaterial({ color, transparent: true, opacity: 0.3,
      side: engine.DoubleSide, depthTest: false, depthWrite: false, toneMapped: false });
    this.edges = new engine.LineBasicMaterial({ color, transparent: true, opacity: 0.95,
      depthTest: false, depthWrite: false, toneMapped: false });
    this.inverse = new engine.Matrix4();
  }

  set(meshes: Mesh[]): void {
    if (meshes.length === this.copies.length && meshes.every((mesh, i) => this.copies[i]?.source === mesh)) return;
    this.clear();
    // Edge extraction is bounded. The translucent fill always uses the exact full geometry.
    let edgeTriangles = 0;
    for (const source of meshes) {
      const ghost = source.clone(false);
      ghost.name = 'Selected part see-through surface'; ghost.material = this.fill;
      ghost.matrixAutoUpdate = false; ghost.visible = this.seeThrough; ghost.renderOrder = 1000;
      ghost.frustumCulled = false;
      ghost.castShadow = false; ghost.receiveShadow = false; ghost.raycast = () => {};
      ghost.onBeforeRender = () => {}; ghost.onAfterRender = () => {};
      if (ghost instanceof this.engine.InstancedMesh) ghost.instanceColor = null;
      this.group.add(ghost);
      let lines: Object3D | null = null;
      const triangles = (source.geometry.index?.count ?? source.geometry.getAttribute('position')?.count ?? 0) / 3;
      const deformed = source instanceof this.engine.SkinnedMesh || source instanceof this.engine.InstancedMesh
        || Boolean(source.morphTargetInfluences?.length) || 'isBatchedMesh' in source;
      if (!deformed && edgeTriangles + triangles <= 100_000 && source.geometry.drawRange.start === 0
        && source.geometry.drawRange.count === Infinity) {
        let geometry = this.derived.get(source.geometry);
        if (!geometry) { geometry = new this.engine.EdgesGeometry(source.geometry, 35); this.derived.set(source.geometry, geometry); }
        lines = new this.engine.LineSegments(geometry, this.edges);
        lines.name = 'Selected part shape edges'; lines.matrixAutoUpdate = false;
        lines.renderOrder = 1001; lines.raycast = () => {}; this.group.add(lines);
        edgeTriangles += triangles;
      }
      this.copies.push({ source, ghost, lines });
    }
    this.update();
  }

  update(): void {
    if (!this.copies.length) return;
    this.group.updateWorldMatrix(true, false);
    this.inverse.copy(this.group.matrixWorld).invert();
    for (const { source, ghost, lines } of this.copies) {
      source.updateWorldMatrix(true, false);
      ghost.matrix.multiplyMatrices(this.inverse, source.matrixWorld);
      ghost.matrixWorldNeedsUpdate = true;
      if (ghost.morphTargetInfluences && source.morphTargetInfluences) {
        ghost.morphTargetInfluences = source.morphTargetInfluences;
      }
      if (source instanceof this.engine.SkinnedMesh && ghost instanceof this.engine.SkinnedMesh) {
        ghost.bindMatrix.copy(source.bindMatrix); ghost.bindMatrixInverse.copy(source.bindMatrixInverse);
      }
      if (source instanceof this.engine.InstancedMesh && ghost instanceof this.engine.InstancedMesh) {
        ghost.count = source.count;
        ghost.instanceMatrix.copy(source.instanceMatrix); ghost.instanceMatrix.needsUpdate = true;
      }
      if (lines) { lines.matrix.copy(ghost.matrix); lines.matrixWorldNeedsUpdate = true; }
    }
  }

  setSeeThrough(enabled: boolean): void {
    this.seeThrough = enabled;
    for (const { ghost } of this.copies) ghost.visible = enabled;
  }

  clear(): void {
    for (const { ghost, lines } of this.copies) {
      ghost.removeFromParent(); lines?.removeFromParent();
      if (ghost instanceof this.engine.InstancedMesh) ghost.dispose();
    }
    this.derived.forEach(geometry => geometry.dispose());
    this.derived.clear(); this.copies.length = 0;
  }

  dispose(): void { this.clear(); this.fill.dispose(); this.edges.dispose(); this.group.removeFromParent(); }
}
