import { z } from 'zod';
import type { components } from '../generated/api';

const deviceSchema = z.object({
  id: z.uuid(), name: z.string(), paired_at: z.iso.datetime({ offset: true }), last_seen_at: z.iso.datetime({ offset: true }),
});
export const headsetStatusSchema = z.object({
  enabled: z.boolean(), addresses: z.array(z.url({ protocol: /^https$/ })),
  pairing: z.object({ code: z.string(), expires_in_seconds: z.number().int() }).nullable(),
  devices: z.array(deviceSchema), certificate_sha256: z.string().nullable().optional(), problem: z.string().nullable().optional(),
  usb: z.boolean(),
}) satisfies z.ZodType<components['schemas']['HeadsetStatus']>;
export type HeadsetStatus = z.infer<typeof headsetStatusSchema>;

export const usbStatusSchema = z.object({
  available: z.boolean(),
  devices: z.array(z.object({ serial: z.string(), name: z.string(), state: z.enum(['ready', 'unauthorized', 'offline', 'no_permission']) })),
  connected: z.string().nullable(), problem: z.string().nullable().optional(),
}) satisfies z.ZodType<components['schemas']['UsbStatus']>;
export type UsbStatus = z.infer<typeof usbStatusSchema>;

export const showResultSchema = z.object({ watching: z.boolean() }) satisfies z.ZodType<components['schemas']['ShowResult']>;
export const shownReportSchema = z.object({
  report_id: z.uuid().nullable(), sequence: z.number().int(),
}) satisfies z.ZodType<components['schemas']['ShownReport']>;

export const headsetIdentitySchema = z.object({
  paired: z.boolean(), name: z.string().nullable().optional(), local: z.boolean(),
}) satisfies z.ZodType<components['schemas']['HeadsetIdentity']>;

export const headsetReportSchema = z.object({
  id: z.uuid(), session_id: z.uuid(), filename: z.string(), title: z.string().nullable().default(null), created_at: z.iso.datetime({ offset: true }),
  findings: z.number().int().nonnegative(), sample_data: z.boolean(), model_asset_id: z.uuid().nullable(),
  dismissed_findings: z.array(z.string()),
}) satisfies z.ZodType<components['schemas']['HeadsetReport']>;
export type HeadsetReport = z.infer<typeof headsetReportSchema>;

export type QuestCheckInput = components['schemas']['QuestCheckInput'];
export const questCheckSchema = z.object({
  id: z.uuid(), received_at: z.iso.datetime({ offset: true }), device: z.string(),
  report_id: z.uuid().nullable().optional(), seconds: z.number(), refresh_hz: z.number().nullable().optional(),
  median_fps: z.number(), p95_frame_ms: z.number(), missed_frame_percent: z.number(),
  draw_calls: z.number().int(), triangles: z.number().int(), model_triangles: z.number().int().nullable().optional(),
  model_parts: z.number().int().nullable().optional(), view: z.enum(['nearby', 'whole']), quality: z.enum(['balanced', 'detail']),
  load_seconds: z.number().nullable().optional(), heap_mb: z.number().nullable().optional(), user_agent: z.string(),
}) satisfies z.ZodType<components['schemas']['QuestCheck']>;
export type QuestCheck = z.infer<typeof questCheckSchema>;
