import { z } from 'zod';
import { request } from './logs';
import { headsetIdentitySchema, headsetReportSchema, headsetStatusSchema, questCheckSchema, showResultSchema, shownReportSchema,
  usbStatusSchema, type QuestCheckInput } from '../types/headset';

const root = '/api/v1/headset';
const detail = z.object({ detail: z.string() });

/** For answers with no body. A refusal still carries a message the person can act on. */
async function act(path: string, options: RequestInit): Promise<void> {
  let response: Response;
  try { response = await fetch(path, { ...options, signal: options.signal ?? AbortSignal.timeout(15_000) }); }
  catch { throw new Error('Debrief could not be reached. Keep it open, then try again.'); }
  if (response.ok) return;
  const message = detail.safeParse(await response.json().catch(() => null));
  throw new Error(message.success ? message.data.detail : 'Debrief could not complete this request. Try again.');
}

const post = (body?: unknown): RequestInit => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}),
});

export const headsetApi = {
  status: (signal: AbortSignal) => request(root, headsetStatusSchema, { signal }),
  enable: () => request(`${root}/enable`, headsetStatusSchema, { ...post(), signal: AbortSignal.timeout(30_000) }),
  newCode: () => request(`${root}/code`, headsetStatusSchema, post()),
  disable: () => request(`${root}/disable`, headsetStatusSchema, { ...post(), signal: AbortSignal.timeout(30_000) }),
  remove: (id: string) => act(`${root}/devices/${id}`, { method: 'DELETE' }),
  checks: (signal: AbortSignal) => request(`${root}/checks`, z.array(questCheckSchema), { signal }),
  record: (value: QuestCheckInput) => request(`${root}/checks`, questCheckSchema, post(value)),
  me: (signal: AbortSignal) => request(`${root}/me`, headsetIdentitySchema, { signal }),
  pair: (code: string) => act(`${root}/pair`, post({ code })),
  signOut: () => act(`${root}/sign-out`, post()),
  usb: (signal: AbortSignal) => request(`${root}/usb`, usbStatusSchema, { signal }),
  openUsb: (serial: string, report: string | null) => request(`${root}/usb/open`, usbStatusSchema,
    { ...post({ serial, report_id: report }), signal: AbortSignal.timeout(60_000) }),
  pairUsb: (ticket: string) => act(`${root}/pair-usb`, post({ ticket })),
  show: (report: string) => request(`${root}/show`, showResultSchema, post({ report_id: report })),
  shown: (signal: AbortSignal) => request(`${root}/shown`, shownReportSchema, { signal }),
  reports: (signal: AbortSignal) => request(`${root}/reports`, z.array(headsetReportSchema), { signal }),
};
