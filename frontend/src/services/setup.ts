import { z } from 'zod';
import type { components } from '../generated/api';
import { request } from './logs';

export const setupStateSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('setup'), step: z.enum(['ai', 'robot', 'ready']) }),
  z.object({ state: z.literal('complete'), mode: z.enum(['automatic', 'basic']), completed_at: z.iso.datetime({ offset: true }) }),
]) satisfies z.ZodType<components['schemas']['SetupProgress'] | components['schemas']['SetupComplete']>;
export const setupActionSchema = z.enum(['ai', 'robot', 'ready', 'finish', 'skip']);
export const setupApi = {
  status: (signal: AbortSignal) => request('/api/v1/setup', setupStateSchema, { signal }),
  update: (action: z.infer<typeof setupActionSchema>) => request('/api/v1/setup', setupStateSchema, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }),
  }),
};
