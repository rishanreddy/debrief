import { z } from 'zod';

const componentSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]*$/),
  name: z.string(), subsystem: z.string(), description: z.string(),
  cad_paths: z.array(z.string()), placeholder_paths: z.array(z.string()), mapping_note: z.string(),
});
export type RobotComponent = z.infer<typeof componentSchema>;
export const componentMapSchema = z.object({
  version: z.literal(1),
  cad_hierarchy_key: z.string().optional(),
  model_rotation_degrees: z.tuple([z.number(), z.number(), z.number()]),
  components: z.array(componentSchema),
}).superRefine((map, context) => {
  if (new Set(map.components.map(component => component.id)).size !== map.components.length) {
    context.addIssue({ code: 'custom', message: 'Logical component IDs must be unique' });
  }
});
export type ComponentMap = z.infer<typeof componentMapSchema>;
export const modelCatalogSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ready'), url: z.string().startsWith('/models/robot/') }),
  z.object({ kind: z.literal('missing') }),
  z.object({ kind: z.literal('ambiguous'), candidates: z.array(z.string()) }),
]);
export type ModelCatalog = z.infer<typeof modelCatalogSchema>;
export type ModelKind = 'cad' | 'placeholder';
export type ModelState =
  | { kind: 'loading'; message: string }
  | { kind: 'ready'; modelKind: ModelKind; meshes: number; parts: number; renderMeshes: number; nodes: number; unmapped: string[] }
  | { kind: 'error'; message: string };
export type XRState =
  | { kind: 'checking' }
  | { kind: 'available' }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'immersive' };
export interface NodeInfo {
  sourceNodeId?: number;
  path: string;
  name: string;
  depth: number;
  isMesh: boolean;
  componentIds: string[];
}
export interface SelectedObject {
  name: string;
  path: string;
  componentId: string | null;
  meshCount: number;
}
export type SelectionAnchor = { x: number; y: number; rect: { left: number; top: number; width: number; height: number } } | null;
export type ConnectionState = 'connecting' | 'connected' | 'disconnected';
export interface InspectionState { isolated: boolean; hiddenMeshes: number; quality: 'balanced' | 'detail' }
export interface RenderStats { fps: number; calls: number; triangles: number; immersive: boolean }
