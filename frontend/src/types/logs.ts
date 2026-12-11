import { z } from 'zod';

const sourceFileSchema = z.object({ role: z.enum(['wpilog', 'dslog', 'dsevents']), name: z.string(), size_bytes: z.number().int().nonnegative(), sha256: z.string().regex(/^[a-f0-9]{64}$/) });
const summarySchema = z.object({
  title: z.string().nullable(), duration_seconds: z.number().nonnegative().nullable(), enabled_seconds: z.number().nonnegative().nullable(),
  minimum_battery_volts: z.number().nullable(), brownouts: z.number().int().nonnegative(), comms_drops_enabled: z.number().int().nonnegative(),
  comms_drops: z.number().int().nonnegative(), errors: z.number().int().nonnegative(), warnings: z.number().int().nonnegative(),
  driver_station_version: z.string().nullable(), board: z.string().nullable(),
});
const importBase = z.object({
  id: z.uuid(), filename: z.string(), origin: z.enum(['uploaded', 'sample']),
  created_at: z.iso.datetime({ offset: true }), size_bytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  format: z.enum(['wpilog', 'driver_station']).default('wpilog'), files: z.array(sourceFileSchema).default([]),
});
const time = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable();
const readyImportSchema = importBase.extend({
  status: z.enum(['ready', 'partial']), sample_count: z.number().int().nonnegative(),
  signal_count: z.number().int().nonnegative(), first_time_us: time, last_time_us: time,
  warnings: z.array(z.string()),
  started_at: z.iso.datetime({ offset: true }).nullable().default(null), summary: summarySchema.nullable().default(null),
});
export const logImportSchema = z.discriminatedUnion('status', [
  importBase.extend({ status: z.enum(['queued', 'processing']) }), readyImportSchema,
  importBase.extend({ status: z.literal('failed'), message: z.string() }),
  importBase.extend({ status: z.literal('cancelled') }),
]);
export type LogImport = z.infer<typeof logImportSchema>;
export type ReadyImport = z.infer<typeof readyImportSchema>;
export const importPageSchema = z.object({ items: z.array(logImportSchema), next_offset: z.number().int().nullable() });
export const signalSchema = z.object({
  id: z.number().int().positive(), name: z.string(), data_type: z.string(), unit: z.string().nullable(),
  sample_count: z.number().int().nonnegative(), first_time_us: time, last_time_us: time,
  source: z.enum(['wpilog', 'dslog', 'dsevents']).nullable().default(null),
});
export type LogSignal = z.infer<typeof signalSchema>;
export const signalPageSchema = z.object({ items: z.array(signalSchema), next_offset: z.number().int().nullable() });
const recordSchema = z.object({
  ordinal: z.number().int().positive(), signal_id: z.number().int().positive(),
  timestamp_us: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), value: z.string(),
  quality: z.enum(['decoded', 'unsupported', 'invalid']), byte_offset: z.number().int().nonnegative(),
  byte_length: z.number().int().positive(), metadata: z.string(),
});
export const recordPageSchema = z.object({ items: z.array(recordSchema), next_after: z.number().int().nullable() });
export const evidenceSchema = z.object({ source: importBase, signal: signalSchema, record: recordSchema });

export function signalLabel(name: string): string {
  const last = name.split('/').filter(Boolean).at(-1) ?? name;
  return last.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
}

export function logTime(microseconds: number): string { return `${(microseconds / 1_000_000).toFixed(3)} s`; }
