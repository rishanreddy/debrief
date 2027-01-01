import { z } from 'zod';
import { evidenceSchema, importPageSchema, logImportSchema, recordPageSchema, signalPageSchema, stationLogsSchema } from '../types/logs';

const base = '/api/v1/sessions';
const errorSchema = z.object({ detail: z.string() });

async function send(path: string, options: RequestInit): Promise<Response> {
  try {
    return await fetch(path.startsWith('/api/') ? path : `${base}${path}`, { ...options, signal: options.signal ?? AbortSignal.timeout(15_000) });
  } catch {
    throw new Error('Debrief could not be reached. Keep it open, then try again.');
  }
}

async function body(response: Response): Promise<unknown> {
  try { return await response.json(); }
  catch { throw new Error('Debrief could not read the response. Try opening the log again.'); }
}

export async function request<T>(path: string, schema: z.ZodType<T>, options: RequestInit = {}): Promise<T> {
  const response = await send(path, options);
  const data = await body(response);
  if (!response.ok) {
    const error = errorSchema.safeParse(data);
    throw new Error(error.success ? error.data.detail : 'Debrief could not complete this request. Check your choices and try again.');
  }
  const result = schema.safeParse(data);
  if (!result.success) throw new Error('Debrief could not read the response. Try opening the log again.');
  return result.data;
}

export const logsApi = {
  list: (offset: number, signal: AbortSignal) => request(`?offset=${offset}`, importPageSchema, { signal }),
  get: (id: string, signal: AbortSignal) => request(`/${id}`, logImportSchema, { signal }),
  upload: (file: File) => request(`/import?filename=${encodeURIComponent(file.name)}`, logImportSchema, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
    signal: AbortSignal.timeout(120_000),
  }),
  uploadDriverStation: (file: File) => {
    const data = new FormData();
    data.append('dsevents', file);
    return request('/import/driver-station', logImportSchema, { method: 'POST', body: data, signal: AbortSignal.timeout(120_000) });
  },
  station: (limit: number, signal: AbortSignal) => request(`/api/v1/station-logs?limit=${limit}`, stationLogsSchema, { signal }),
  openStation: (name: string) => request('/api/v1/station-logs/open', logImportSchema, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }), signal: AbortSignal.timeout(120_000),
  }),
  sample: () => request('/sample', logImportSchema, { method: 'POST' }),
  cancel: (id: string) => request(`/${id}/cancel`, logImportSchema, { method: 'POST' }),
  retry: (id: string) => request(`/${id}/retry`, logImportSchema, { method: 'POST' }),
  async remove(id: string): Promise<void> {
    const response = await send(`/${id}`, { method: 'DELETE' });
    if (!response.ok) {
      const error = errorSchema.safeParse(await body(response));
      throw new Error(error.success ? error.data.detail : 'The saved copy could not be removed. Try again.');
    }
  },
  signals: (id: string, search: string, offset: number, signal: AbortSignal) => request(
    `/${id}/signals?${new URLSearchParams({ search, offset: String(offset) })}`, signalPageSchema, { signal },
  ),
  records: (id: string, signalId: number, after: number, signal: AbortSignal) => request(
    `/${id}/signals/${signalId}/records?after=${after}`, recordPageSchema, { signal },
  ),
  evidence: (id: string, ordinal: number, signal: AbortSignal) => request(`/${id}/records/${ordinal}`, evidenceSchema, { signal }),
  original: (id: string, role?: 'wpilog' | 'dslog' | 'dsevents') => `${base}/${id}/source${role ? `?file=${role}` : ''}`,
};
