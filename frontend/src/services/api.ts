import { z } from 'zod';
import { healthSchema, reportSchema, scenarioSchema } from '../types/diagnostics';

async function request<T>(path: string, schema: z.ZodType<T>, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...options, headers: { 'Content-Type': 'application/json', ...options.headers },
    signal: options.signal ?? AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Diagnostic server returned HTTP ${response.status}.`);
  const data: unknown = await response.json();
  return schema.parse(data);
}

export const api = {
  health: () => request('/health', healthSchema),
  diagnostics: () => request('/diagnostics', reportSchema),
  scenarios: () => request('/demo/scenarios', z.array(scenarioSchema)),
  activate: (scenarioId: string) => request('/demo/scenario', reportSchema, {
    method: 'POST', body: JSON.stringify({ scenario_id: scenarioId }),
  }),
  reset: () => request('/demo/reset', reportSchema, { method: 'POST' }),
};
