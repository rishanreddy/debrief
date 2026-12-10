import type { BufferGeometry, Material, Mesh, Object3D } from 'three';
import type { Severity } from '../../types/diagnostics';

type Engine = Pick<typeof import('three'), 'Mesh' | 'BufferGeometry' | 'BufferAttribute' | 'Matrix4'>;
export type VisualState = Severity | 'selected' | null;
interface Batch { owner: Object3D; proxy: Mesh; sources: Mesh[] }

export function objectIsVisible(object: Object3D): boolean {
  let node: Object3D | null = object;
  while (node) { if (!node.visible) return false; node = node.parent; }
  return true;
}

/**
 * Temporary render buffers for compatible faces WITHIN one original CAD node.
 * No decimation, welding, quantization, export, or joining different CAD parts.
 * The original objects, attributes, hierarchy, and metadata remain available.
 */
export class PartRenderer {
  private readonly batches: Batch[] = [];
  private readonly originals = new Map<Mesh, boolean>();
  private readonly batchSources = new Map<Mesh, Object3D>();
  private readonly batched = new Set<Mesh>();
  private readonly geometries = new Map<string, BufferGeometry>();
  private targets: Mesh[] = [];
  readonly parts: Set<Object3D>;

  constructor(private engine: Engine, private meshes: Mesh[], owners: Map<Object3D, Object3D>, enabled = true) {
    this.parts = new Set(owners.values());
    const groups = new Map<Object3D, Map<Material, Map<string, Mesh[]>>>();
    const identity = new engine.Matrix4();
    for (const mesh of meshes) {
      this.originals.set(mesh, mesh.visible);
      if (!enabled || Array.isArray(mesh.material) || mesh.material.transparent || mesh.morphTargetInfluences?.length
        || 'isSkinnedMesh' in mesh && mesh.isSkinnedMesh === true
        || 'isInstancedMesh' in mesh && mesh.isInstancedMesh === true
        || 'isBatchedMesh' in mesh && mesh.isBatchedMesh === true) continue;
      // Keep nonstandard render behavior on the source mesh. A proxy must never
      // drop instances, replace an authored matrix, or change layers/callbacks.
      if (!mesh.matrixAutoUpdate || !mesh.matrixWorldAutoUpdate || mesh.layers.mask !== 1
        || mesh.renderOrder !== 0 || !mesh.frustumCulled || mesh.castShadow || mesh.receiveShadow
        || mesh.customDepthMaterial || mesh.customDistanceMaterial
        || mesh.onBeforeRender !== engine.Mesh.prototype.onBeforeRender
        || mesh.onAfterRender !== engine.Mesh.prototype.onAfterRender
        || mesh.onBeforeShadow !== engine.Mesh.prototype.onBeforeShadow
        || mesh.onAfterShadow !== engine.Mesh.prototype.onAfterShadow) continue;
      const owner = owners.get(mesh);
      // Never join sibling CAD nodes. Multi-primitive glTF faces share one owner.
      if (!owner || owner === mesh || mesh.parent !== owner || mesh.userData.roboCADNode === true) continue;
      mesh.updateMatrix();
      if (!mesh.matrix.equals(identity)) continue;
      const geometry = mesh.geometry;
      if ('isInstancedBufferGeometry' in geometry && geometry.isInstancedBufferGeometry === true
        || geometry.groups.length || Object.values(geometry.morphAttributes).some(attributes => attributes.length)
        || geometry.drawRange.start !== 0 || geometry.drawRange.count !== Infinity) continue;
      const attributes = Object.entries(geometry.attributes).sort(([a], [b]) => a.localeCompare(b));
      const position = geometry.getAttribute('position');
      if (!position || attributes.some(([, value]) => !(value instanceof engine.BufferAttribute)
        || !(value.array instanceof Float32Array) || value.normalized || value.count !== position.count)) continue;
      const signature = attributes.map(([name, value]) => `${name}:${value.itemSize}`).join('|');
      let materials = groups.get(owner); if (!materials) { materials = new Map(); groups.set(owner, materials); }
      let layouts = materials.get(mesh.material); if (!layouts) { layouts = new Map(); materials.set(mesh.material, layouts); }
      const sources = layouts.get(signature) ?? []; sources.push(mesh); layouts.set(signature, sources);
    }
    for (const [owner, materials] of groups) for (const [material, layouts] of materials) for (const sources of layouts.values()) {
      if (sources.length < 4) continue;
      const key = sources.map(mesh => mesh.geometry.uuid).join(',');
      let geometry = this.geometries.get(key);
      if (!geometry) { geometry = this.combine(sources); this.geometries.set(key, geometry); }
      const proxy = new engine.Mesh(geometry, material);
      proxy.name = 'Debrief temporary part render buffer';
      proxy.renderOrder = sources[0]?.renderOrder ?? 0;
      owner.add(proxy);
      this.batches.push({ owner, proxy, sources }); this.batchSources.set(proxy, owner);
      for (const mesh of sources) this.batched.add(mesh);
    }
  }

  private combine(sources: Mesh[]): BufferGeometry {
    const first = sources[0];
    if (!first) throw new Error('Cannot create an empty render buffer');
    const geometry = new this.engine.BufferGeometry();
    for (const [name, attribute] of Object.entries(first.geometry.attributes)) {
      const length = sources.reduce((total, mesh) => total + mesh.geometry.getAttribute(name).count * attribute.itemSize, 0);
      const values = new Float32Array(length);
      let offset = 0;
      for (const mesh of sources) {
        const source = mesh.geometry.getAttribute(name);
        if (!(source instanceof this.engine.BufferAttribute) || !(source.array instanceof Float32Array)) {
          throw new Error('CAD attribute layout changed while preparing render buffers');
        }
        values.set(source.array, offset); offset += source.array.length;
      }
      geometry.setAttribute(name, new this.engine.BufferAttribute(values, attribute.itemSize));
    }
    const indexCount = sources.reduce((total, mesh) => total + (mesh.geometry.index?.count ?? mesh.geometry.getAttribute('position').count), 0);
    const indices = new Uint32Array(indexCount);
    let indexOffset = 0; let vertexOffset = 0;
    for (const mesh of sources) {
      const source = mesh.geometry;
      const count = source.index?.count ?? source.getAttribute('position').count;
      for (let i = 0; i < count; i++) indices[indexOffset++] = vertexOffset + (source.index?.getX(i) ?? i);
      vertexOffset += source.getAttribute('position').count;
    }
    geometry.setIndex(new this.engine.BufferAttribute(indices, 1));
    geometry.computeBoundingBox(); geometry.computeBoundingSphere();
    return geometry;
  }

  update(states: Map<Mesh, VisualState>, included: Set<Mesh> | null, hidden: Set<Mesh>,
    highlight: (mesh: Mesh, state: VisualState) => void): void {
    this.targets = [];
    const visible = (mesh: Mesh) => Boolean(this.originals.get(mesh)) && !hidden.has(mesh) && (!included || included.has(mesh));
    for (const mesh of this.meshes) {
      if (this.batched.has(mesh)) continue;
      mesh.visible = visible(mesh); if (mesh.visible) this.targets.push(mesh);
      highlight(mesh, states.get(mesh) ?? null);
    }
    for (const batch of this.batches) {
      const first = batch.sources[0];
      const state = first ? states.get(first) ?? null : null;
      const show = first ? visible(first) : false;
      const uniform = batch.sources.every(mesh => (states.get(mesh) ?? null) === state && visible(mesh) === show);
      batch.proxy.visible = uniform && show;
      if (batch.proxy.visible) { highlight(batch.proxy, state); this.targets.push(batch.proxy); }
      else highlight(batch.proxy, null);
      for (const mesh of batch.sources) {
        // A per-face mapping or mixed visibility falls back to original rendering.
        mesh.visible = !uniform && visible(mesh);
        highlight(mesh, mesh.visible ? states.get(mesh) ?? null : null);
        if (mesh.visible) this.targets.push(mesh);
      }
    }
  }

  pickTargets(): Mesh[] { return this.targets.filter(objectIsVisible); }
  selectionTargets(selected: Set<Mesh>): Mesh[] {
    const proxies = new Set(this.batches.filter(batch => batch.sources.every(mesh => selected.has(mesh))).map(batch => batch.proxy));
    return this.targets.filter(mesh => (selected.has(mesh) || proxies.has(mesh)) && objectIsVisible(mesh));
  }
  sourceObject(object: Object3D): Object3D { return object instanceof this.engine.Mesh ? this.batchSources.get(object) ?? object : object; }
  proxies(): Mesh[] { return this.batches.map(batch => batch.proxy); }
  get renderMeshes(): number { return this.targets.length; }
  /** Draw calls with every part visible: one per render buffer, plus meshes drawn on their own. */
  get fullDrawCalls(): number {
    return this.batches.length + [...this.originals.keys()].filter(mesh => !this.batched.has(mesh)).length;
  }
  dispose(): void {
    for (const batch of this.batches) batch.proxy.removeFromParent();
    this.geometries.forEach(geometry => geometry.dispose());
    this.originals.forEach((visible, mesh) => { mesh.visible = visible; });
    this.batches.length = 0; this.geometries.clear(); this.targets = [];
  }
}
