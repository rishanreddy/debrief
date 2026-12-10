import 'aframe';
import type { Entity } from 'aframe';
import type { Material, Object3D, Texture } from 'three';

// All runtime Three.js objects come from A-Frame's own engine.
export const THREE = AFRAME.THREE;

export function listen(target: EventTarget, name: string, listener: EventListener, options?: AddEventListenerOptions): void {
  target.addEventListener(name, listener, options);
}

export function entity(attributes: Record<string, string> = {}, parent?: Entity): Entity {
  const element = document.createElement('a-entity');
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  parent?.append(element);
  return element;
}

export function text(parent: Entity, value: string, position: string, width = 1.4, color = '#dce8f2'): Entity {
  const element = entity({ position }, parent);
  element.setAttribute('text', {
    value, width, color, wrapCount: 43, anchor: 'left', baseline: 'top',
    font: '/vendor/fonts/Roboto-msdf.json', fontImage: '/vendor/fonts/Roboto-msdf.png',
    negate: false, lineHeight: 55,
  });
  return element;
}

export function disposeObject(root: Object3D): void {
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  const bitmaps = new Set<ImageBitmap>();
  const instances = new Set<InstanceType<typeof THREE.InstancedMesh>>();
  const geometries = new Set<InstanceType<typeof THREE.BufferGeometry>>();
  root.traverse(object => {
    if (!(object instanceof THREE.Mesh) && !(object instanceof THREE.Line) && !(object instanceof THREE.Points)) return;
    if (object instanceof THREE.InstancedMesh) instances.add(object);
    geometries.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      materials.add(material);
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) textures.add(value);
      }
    }
  });
  for (const texture of textures) {
    const source: unknown = texture.source.data;
    for (const image of Array.isArray(source) ? source : [source]) {
      if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) bitmaps.add(image);
    }
  }
  instances.forEach(mesh => mesh.dispose());
  geometries.forEach(geometry => geometry.dispose());
  materials.forEach(material => material.dispose());
  textures.forEach(texture => texture.dispose());
  // Texture.dispose releases GPU storage, but does not close decoded images.
  bitmaps.forEach(bitmap => bitmap.close());
}
