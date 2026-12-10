import type { Mesh } from 'three';

/** A reversible view filter. Geometry and diagnostic mappings are unchanged. */
export class InspectionVisibility {
  isolated: Set<Mesh> | null = null;
  readonly hidden = new Set<Mesh>();
  isolate(meshes: Mesh[]): void { if (meshes.length) { this.isolated = new Set(meshes); for (const mesh of meshes) this.hidden.delete(mesh); } }
  hide(meshes: Mesh[]): void { for (const mesh of meshes) this.hidden.add(mesh); }
  showAll(): void { this.isolated = null; this.hidden.clear(); }
}
