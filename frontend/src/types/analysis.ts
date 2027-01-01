import { z } from 'zod';
import type { components } from '../generated/api';
import { signalSchema } from './logs';

const bindingSchema = z.object({
  signal_id: z.number().int().positive(), component_id: z.string(),
  meaning: z.enum(['context', 'connected', 'fault', 'valid', 'brownout', 'voltage']),
  semantics: z.enum(['periodic', 'on_change', 'event', 'unknown']), unit: z.string().nullable(),
  threshold: z.number().nullable(), minimum_duration_ms: z.number().int(), minimum_samples: z.number().int(),
});
const configuredComponentSchema = z.object({ id: z.string(), name: z.string(), cad_paths: z.array(z.string()), placeholder_paths: z.array(z.string()) });
export const revisionSchema = z.object({
  id: z.uuid(), session_id: z.uuid(), created_at: z.iso.datetime({ offset: true }), name: z.string(),
  model_fingerprint: z.string(), hierarchy_key: z.string(), components: z.array(configuredComponentSchema),
  bindings: z.array(bindingSchema),
  model_asset_id: z.uuid().nullable().optional(),
}) satisfies z.ZodType<components['schemas']['RobotRevision']>;
export type RobotRevision = z.infer<typeof revisionSchema>;
export const PART_KINDS = ['electronics', 'motor', 'sensor', 'mechanism', 'structure', 'other'] as const;
const CONTROL_ROLES = ['roboRIO', 'robot radio', 'power distribution', 'battery', 'main breaker'] as const;
const PURPOSES = ['drivetrain', 'intake', 'shooter', 'arm', 'elevator', 'climber', 'indexer', 'other'] as const;
const modelPartSchema = z.object({ id: z.string().regex(/^ai_[a-z0-9_]+$/), name: z.string(), assembly: z.string(), node_id: z.number().int().nonnegative().nullable(), placeholder_paths: z.array(z.string()).max(4),
  kind: z.enum(PART_KINDS).default('other'), count: z.number().int().positive().default(1),
  role: z.enum(CONTROL_ROLES).nullable().default(null), subsystem: z.string().nullable().default(null), purpose: z.enum(PURPOSES).nullable().default(null) });
const outlineSchema = z.object({ id: z.string().nullable().default(null), name: z.string(), parts: z.number().int().nonnegative(), notable: z.array(z.string()).default([]), purpose: z.enum(PURPOSES).nullable().default(null) });
export const cadInventorySchema = z.object({ found: z.array(z.string()).max(12).default([]), missing: z.array(z.string()).max(8).default([]) });
export type CadInventory = z.infer<typeof cadInventorySchema>;
export const cadMapSchema = z.object({
  model_id: z.uuid(), model_name: z.string(), inventory: cadInventorySchema,
  outline: z.array(outlineSchema), parts: z.array(modelPartSchema),
  questions: z.array(z.object({
    id: z.string(), text: z.string(), options: z.array(z.object({ value: z.string(), label: z.string() })),
    answer: z.string().nullable(), decided_by: z.enum(['team', 'ai', 'name']).nullable(), suggestion: z.string().nullable(),
  })),
  audit: z.enum(['waiting', 'running', 'done', 'failed']), audit_message: z.string().nullable(),
});
export type CadMap = z.infer<typeof cadMapSchema>;
const modelContextSchema = z.object({ fingerprint: z.string().regex(/^[a-f0-9]{64}$/), kind: z.enum(['cad', 'placeholder', 'unavailable']), parts: z.array(modelPartSchema).max(120), total_parts: z.number().int().nonnegative(), limitation: z.string().nullable(), outline: z.array(outlineSchema).default([]), inventory: cadInventorySchema.nullable().optional() });
export const suggestedPartSchema = modelPartSchema.extend({ signal_id: z.number().int().positive(), explanation: z.string(), confidence: z.enum(['likely', 'uncertain']) });
export type SuggestedPart = z.infer<typeof suggestedPartSchema>;
const sourceReferenceSchema = z.object({
  ordinal: z.number().int().positive(), signal_id: z.number().int().positive(), signal_name: z.string(),
  timestamp_us: z.number().int().nonnegative(), value: z.string(), byte_offset: z.number().int(), byte_length: z.number().int(),
});
const realFindingSchema = z.object({
  id: z.string(), origin: z.enum(['rule', 'llm']), category: z.string(), severity: z.enum(['info', 'warning', 'critical']),
  title: z.string(), observation: z.string(), hypotheses: z.array(z.string()),
  components: z.array(z.object({ id: z.string(), name: z.string() })), start_us: z.number().int(), end_us: z.number().int(),
  evidence: z.array(sourceReferenceSchema).min(1), recommended_checks: z.array(z.string()), limitations: z.array(z.string()),
  suggested_parts: z.array(suggestedPartSchema).max(3).default([]),
  location_note: z.string().nullable().default(null),
});
export type RealFinding = z.infer<typeof realFindingSchema>;
export const analysisReportSchema = z.object({
  id: z.uuid(), job_id: z.uuid(), session_id: z.uuid(), filename: z.string(), source_sha256: z.string(),
  sample_data: z.boolean(), created_at: z.iso.datetime({ offset: true }), revision: revisionSchema.nullable(),
  assessment: z.enum(['findings', 'no_findings', 'incomplete']), findings: z.array(realFindingSchema),
  coverage: z.object({ total_records: z.number().int(), checked_records: z.number().int(), ai_reviewed_records: z.number().int(),
    ai_total_chunks: z.number().int(), ai_completed_chunks: z.number().int(), notable_total: z.number().int(), notable_reviewed: z.number().int(),
    ai_rejected_proposals: z.number().int().nonnegative().default(0), read_in_full: z.boolean().default(false), limitations: z.array(z.string()) }),
  provenance: z.object({ parser_version: z.string(), rules_version: z.string(), prompt_version: z.string(),
    connection_id: z.uuid().nullable(), provider: z.string().nullable(), model_id: z.string().nullable(),
    request_limit: z.number().int(), calls_made: z.number().int(), source_report_id: z.uuid().nullable().optional() }),
  model_context: modelContextSchema.nullable().optional(),
  model_asset_id: z.uuid().nullable().optional(),
}) satisfies z.ZodType<components['schemas']['AnalysisReport']>;
export type AnalysisReport = z.infer<typeof analysisReportSchema>;
export const analysisJobSchema = z.object({
  id: z.uuid(), session_id: z.uuid(), created_at: z.iso.datetime({ offset: true }),
  status: z.enum(['queued', 'processing', 'completed', 'partial', 'failed', 'cancelled']), stage: z.string(),
  completed_chunks: z.number().int(), total_chunks: z.number().int(), report_id: z.uuid().nullable(), message: z.string().nullable(),
}) satisfies z.ZodType<components['schemas']['AnalysisJob']>;
export const reviewSchema = z.object({
  id: z.uuid(), report_id: z.uuid(), finding_id: z.string(), created_at: z.iso.datetime({ offset: true }),
  status: z.enum(['confirmed', 'dismissed', 'unresolved']), note: z.string(),
});
export const connectionSchema = z.object({
  id: z.uuid(), name: z.string(), provider: z.enum(['openai', 'chatgpt_plan', 'anthropic', 'gemini', 'openrouter', 'ollama', 'compatible', 'opencode']),
  endpoint: z.string().nullable(), state: z.enum(['connected', 'signed_out', 'plan_disabled', 'needs_sign_in']),
  account_label: z.string().nullable(), client_id: z.string().nullable(), subject: z.string().nullable(),
  updated_at: z.iso.datetime({ offset: true }), usage_source: z.enum(['api', 'chatgpt_plan', 'local']),
  credential_required: z.boolean().default(true),
  review_allowed: z.boolean(), preferred_model: z.string().nullable(), chosen_at: z.iso.datetime({ offset: true }).nullable(),
}) satisfies z.ZodType<components['schemas']['AIConnection']>;
export type AIConnection = z.infer<typeof connectionSchema>;
/** What Debrief will use automatically, or the one thing still needed before it can. */
export const aiDefaultSchema = z.object({
  state: z.enum(['ready', 'needs_connection', 'needs_permission', 'needs_sign_in', 'unavailable']),
  connection: connectionSchema.nullable(), model_id: z.string().nullable(), message: z.string().nullable(),
}) satisfies z.ZodType<components['schemas']['AIDefault']>;
export type AIDefault = z.infer<typeof aiDefaultSchema>;
export const availableModelSchema = z.object({ id: z.string(), name: z.string() });
/** How far OpenCode setup has come on this computer: installed, signed in to a provider, model chosen. */
export const openCodeStatusSchema = z.object({
  installed: z.boolean(), version: z.string().nullable().optional(),
  providers: z.array(z.object({ id: z.string(), name: z.string(), models: z.number().int().nonnegative() })).default([]),
  models: z.array(availableModelSchema).default([]), problem: z.string().nullable().optional(),
  connection: connectionSchema.nullable().optional(),
});
/** What one account signed in to OpenCode did when asked a tiny question. No log is sent. */
export const openCodeAccountCheckSchema = z.object({
  provider_id: z.string(), provider_name: z.string(), model_id: z.string(), model_name: z.string(), ok: z.boolean(), problem: z.string().nullable(),
}) satisfies z.ZodType<components['schemas']['OpenCodeAccountCheck']>;
export type OpenCodeAccountCheck = z.infer<typeof openCodeAccountCheckSchema>;
export const modelIdentitySchema = z.object({ fingerprint: z.string(), kind: z.enum(['cad', 'placeholder', 'unavailable']) });
export const seriesSchema = z.object({ signal: signalSchema,
  points: z.array(z.object({ timestamp_us: z.number(), value: z.number().finite(), ordinal: z.number().int() })),
  total_readings: z.number().int(), downsampled: z.boolean(), limitation: z.string().nullable(),
});
