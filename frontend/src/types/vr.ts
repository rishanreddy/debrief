/** The scene gets only display data. The page owns validated reports, requests, and routing. */
export type VRLibrary =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; reports: { id: string; title: string; summary: string }[]; selectedId: string | null };

export interface ModelSource { modelUrl: string; mappingUrl: string }

export type VRWorkspaceStatus = { kind: 'ready' } | { kind: 'loading'; message: string } | { kind: 'error'; message: string };
