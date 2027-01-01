import { z } from 'zod';

const sourceFileSchema = z.object({ role: z.enum(['wpilog', 'dslog', 'dsevents']), name: z.string(), size_bytes: z.number().int().nonnegative(), sha256: z.string().regex(/^[a-f0-9]{64}$/) });
const summarySchema = z.object({
  title: z.string().nullable(), duration_seconds: z.number().nonnegative().nullable(), enabled_seconds: z.number().nonnegative().nullable(),
  minimum_battery_volts: z.number().nullable(), brownouts: z.number().int().nonnegative(), comms_drops_enabled: z.number().int().nonnegative(),
  comms_drops: z.number().int().nonnegative(), errors: z.number().int().nonnegative(), warnings: z.number().int().nonnegative(),
  driver_station_version: z.string().nullable(), board: z.string().nullable(),
});
const resultSchema = z.object({ issues: z.number().int().nonnegative(), critical: z.number().int().nonnegative(), conclusive: z.boolean() });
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
  result: resultSchema.nullable().default(null),
});
export const logImportSchema = z.discriminatedUnion('status', [
  importBase.extend({ status: z.enum(['queued', 'processing']) }), readyImportSchema,
  importBase.extend({ status: z.literal('failed'), message: z.string() }),
  importBase.extend({ status: z.literal('cancelled') }),
]);
export type LogImport = z.infer<typeof logImportSchema>;
export type ReadyImport = z.infer<typeof readyImportSchema>;
export const importPageSchema = z.object({ items: z.array(logImportSchema), next_offset: z.number().int().nullable() });
/** Logs in this computer's own Driver Station folder that have not been opened yet. */
export const stationLogsSchema = z.object({
  items: z.array(z.object({ name: z.string(), started_at: z.iso.datetime({ offset: true }).nullable(), title: z.string().nullable(), size_bytes: z.number().int().nonnegative() })),
  more: z.boolean(),
});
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

/** What the team calls a log: its match, or the name the Driver Station gave the file. */
export function logTitle(source: LogImport): string {
  return (source.status === 'ready' || source.status === 'partial') && source.summary?.title || source.filename;
}

export function startedAt(time: string): string {
  return new Date(time).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** What the newest check of a saved log found, for the list of saved logs. */
export function resultLabel(result: NonNullable<ReadyImport['result']>): string {
  if (!result.issues) return result.conclusive ? 'No problems found' : 'Nothing found, checks incomplete';
  return `${result.issues} possible ${result.issues === 1 ? 'issue' : 'issues'}${result.critical ? `, ${result.critical} critical` : ''}`;
}

export function logTime(microseconds: number): string { return `${(microseconds / 1_000_000).toFixed(3)} s`; }
