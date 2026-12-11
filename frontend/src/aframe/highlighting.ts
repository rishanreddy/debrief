import type { Material, Mesh } from 'three';
import type { Severity } from '../types/diagnostics';
import { THREE } from './runtime';

export const STATE_COLORS = { selected: '#3b6ff5', info: '#3b6ff5', warning: '#edb657', critical: '#f16d73' };
type MeshMaterial = Material | Material[];

export class MaterialHighlights {
  private readonly originals = new Map<Mesh, MeshMaterial>();
  private readonly clones = new Map<Mesh, MeshMaterial>();

  apply(mesh: Mesh, state: Severity | 'selected' | null): void {
    if (!state) {
      const original = this.originals.get(mesh);
      if (original) mesh.material = original;
      return;
    }
    if (!this.originals.has(mesh)) this.originals.set(mesh, mesh.material);
    let copy = this.clones.get(mesh);
    if (!copy) {
      copy = Array.isArray(mesh.material) ? mesh.material.map(material => material.clone()) : mesh.material.clone();
      this.clones.set(mesh, copy);
    }
    for (const material of Array.isArray(copy) ? copy : [copy]) {
      if ('color' in material && material.color instanceof THREE.Color) material.color.set(STATE_COLORS[state]);
      if ('emissive' in material && material.emissive instanceof THREE.Color) material.emissive.set(STATE_COLORS[state]);
      if ('emissiveIntensity' in material) material.emissiveIntensity = 0.38;
    }
    mesh.material = copy;
  }

  restoreAll(): void { this.originals.forEach((material, mesh) => { mesh.material = material; }); }
  dispose(): void {
    this.restoreAll();
    this.clones.forEach(material => (Array.isArray(material) ? material : [material]).forEach(copy => copy.dispose()));
    this.originals.clear(); this.clones.clear();
  }
}
