import { z } from 'zod';
import type { components } from '../generated/api';
import { request } from './logs';
import type { IncomingFile } from '../lib/intake';
import { cadInventorySchema, cadMapSchema, type PART_KINDS } from '../types/analysis';

export const modelAssetSchema = z.object({
  id: z.uuid(), name: z.string().min(1).max(180), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  file_count: z.number().int().positive().max(2048), size_bytes: z.number().int().positive(),
  created_at: z.iso.datetime({ offset: true }), model_url: z.string().startsWith('/api/v1/model-assets/'),
  mapping_url: z.string().startsWith('/api/v1/model-assets/'),
  inventory: cadInventorySchema.nullable().optional(),
}) satisfies z.ZodType<components['schemas']['ModelAsset']>;
export const modelAssets = {
  current: (signal: AbortSignal) => request('/api/v1/model-assets/current', z.object({ asset: modelAssetSchema.nullable() }), { signal }),
  get: (id: string, signal: AbortSignal) => request(`/api/v1/model-assets/${id}`, modelAssetSchema, { signal }),
  upload: (files: IncomingFile[]) => {
    const body = new FormData();
    for (const { file, path } of files) body.append('files', file, path);
    return request('/api/v1/model-assets', modelAssetSchema, { method: 'POST', body, signal: AbortSignal.timeout(300_000) });
  },
  map: (assetId: string, signal?: AbortSignal) => request(`/api/v1/model-assets/${assetId}/map`, cadMapSchema, { signal }),
  answer: (assetId: string, value: { question_id: string; value: string }) => request(`/api/v1/model-assets/${assetId}/map/answers`, cadMapSchema, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
  }),
  fixKind: (assetId: string, value: { part_id: string; kind: (typeof PART_KINDS)[number] }) => request(`/api/v1/model-assets/${assetId}/map/kinds`, cadMapSchema, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
  }),
  check: (assetId: string) => request(`/api/v1/model-assets/${assetId}/map/check`, cadMapSchema, { method: 'POST' }),
};
