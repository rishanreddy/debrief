import { z } from 'zod';
import type { Object3D } from 'three';
import { THREE } from '../runtime';

const loadedSchema = z.object({ parser: z.object({ associations: z.map(z.unknown(), z.unknown()) }) });
const associationSchema = z.object({ nodes: z.number().optional(), meshes: z.number().optional(), primitives: z.number().optional() });

/** Mark real glTF nodes using the loader's associations, without rewriting CAD. */
export const cadMetadataPlugin = {
  name: 'DebriefCADMetadata',
  afterRoot(value: unknown): void {
    const result = loadedSchema.safeParse(value);
    if (!result.success) return;
    for (const [object, reference] of result.data.parser.associations) {
      if (!(object instanceof THREE.Object3D)) continue;
      const association = associationSchema.safeParse(reference);
      if (!association.success) continue;
      if (association.data.nodes !== undefined) {
        object.userData.roboCADNode = true;
        object.userData.roboCADNodeId = association.data.nodes;
      }
      else if (association.data.primitives !== undefined) object.userData.roboCADPrimitive = true;
    }
  },
};

export function cadOwner(mesh: Object3D): Object3D {
  let node: Object3D | null = mesh;
  while (node) {
    if (node.userData.roboCADNode === true) return node;
    node = node.parent;
  }
  return mesh;
}
