import { z } from 'zod';
import type { components } from '../generated/api';
import { request } from './logs';
import { aiDefaultSchema, analysisJobSchema, analysisReportSchema, availableModelSchema, connectionSchema, openCodeAccountCheckSchema, openCodeStatusSchema,
  modelIdentitySchema, reviewSchema, revisionSchema, seriesSchema } from '../types/analysis';

function json(value: unknown): RequestInit { return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) }; }
const root = '/api/v1';
export const analysisApi = {
  model: (signal: AbortSignal, assetId?: string | null) => request(`${root}/robot-model${assetId ? `?model_asset_id=${encodeURIComponent(assetId)}` : ''}`, modelIdentitySchema, { signal }),
  revisions: (session: string, signal: AbortSignal) => request(`${root}/sessions/${session}/revisions`, z.array(revisionSchema), { signal }),
  saveRevision: (session: string, value: components['schemas']['RevisionInput']) => request(`${root}/sessions/${session}/revisions`, revisionSchema, json(value)),
  carryOver: (session: string, value: components['schemas']['CarryOverInput']) => request(`${root}/sessions/${session}/revisions/carry-over`, revisionSchema.nullable(), json(value)),
  jobs: (session: string, signal: AbortSignal) => request(`${root}/sessions/${session}/jobs`, z.array(analysisJobSchema), { signal }),
  job: (id: string, signal: AbortSignal) => request(`${root}/jobs/${id}`, analysisJobSchema, { signal }),
  run: (session: string, value: Omit<components['schemas']['AnalysisRequest'], 'robot_description' | 'max_calls' | 'time_budget_seconds'> & Partial<Pick<components['schemas']['AnalysisRequest'], 'robot_description' | 'max_calls' | 'time_budget_seconds'>>, key: string) => request(`${root}/sessions/${session}/analyses`, analysisJobSchema, {
    ...json({ robot_description: '', max_calls: 4, time_budget_seconds: 90, ...value }), headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, signal: AbortSignal.timeout(30_000),
  }),
  cancel: (id: string) => request(`${root}/jobs/${id}/cancel`, analysisJobSchema, json({})),
  reports: (session: string, signal: AbortSignal) => request(`${root}/sessions/${session}/reports`, z.array(analysisReportSchema), { signal }),
  report: (id: string, signal: AbortSignal) => request(`${root}/reports/${id}`, analysisReportSchema, { signal }),
  reviews: (id: string, signal: AbortSignal) => request(`${root}/reports/${id}/reviews`, z.array(reviewSchema), { signal }),
  review: (report: string, finding: string, value: components['schemas']['ReviewInput']) => request(`${root}/reports/${report}/findings/${finding}/reviews`, reviewSchema, json(value)),
  series: (session: string, signalId: number, signal: AbortSignal) => request(`${root}/sessions/${session}/series?signal_id=${signalId}`, seriesSchema, { signal }),
  connections: (signal: AbortSignal) => request(`${root}/ai/connections`, z.array(connectionSchema), { signal }),
  connect: (value: components['schemas']['ConnectionInput']) => request(`${root}/ai/connect`, aiDefaultSchema, { ...json(value), signal: AbortSignal.timeout(45_000) }),
  models: (id: string, signal: AbortSignal) => request(`${root}/ai/connections/${id}/models`, z.array(availableModelSchema), { signal }),
  aiDefault: (signal: AbortSignal) => request(`${root}/ai/default`, aiDefaultSchema, { signal }),
  chooseAI: (value: components['schemas']['AIChoice']) => request(`${root}/ai/default`, aiDefaultSchema, { ...json(value), method: 'PUT', signal: AbortSignal.timeout(45_000) }),
  connectLocalAI: () => request(`${root}/ai/local`, aiDefaultSchema, { method: 'POST', signal: AbortSignal.timeout(30_000) }),
  // The first check starts OpenCode, and choosing a model waits for its one-word test reply.
  openCode: (signal: AbortSignal) => request(`${root}/ai/opencode`, openCodeStatusSchema, { signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]) }),
  // One tiny request per account, tried at the same time.
  checkOpenCode: () => request(`${root}/ai/opencode/check`, z.array(openCodeAccountCheckSchema), { method: 'POST', signal: AbortSignal.timeout(120_000) }),
  useOpenCode: (value: components['schemas']['OpenCodeChoice']) => request(`${root}/ai/opencode`, aiDefaultSchema, { ...json(value), signal: AbortSignal.timeout(90_000) }),
  signIn: (connection: string | null, sessionId: string | null = null, allowReview = false) => request(`${root}/ai/chatgpt/start`, z.object({ authorization_url: z.url().startsWith('https://auth.openai.com/') }), { ...json({ connection_id: connection, session_id: sessionId, allow_review: allowReview }), signal: AbortSignal.timeout(120_000) }),
  openRouterSignIn: (sessionId: string | null = null, allowReview = false) => request(`${root}/ai/openrouter/start`, z.object({ authorization_url: z.url().startsWith('https://openrouter.ai/') }), { ...json({ connection_id: null, session_id: sessionId, allow_review: allowReview }), signal: AbortSignal.timeout(30_000) }),
  disconnect: (id: string) => request(`${root}/ai/connections/${id}/disconnect`, z.object({ remote_revocation_confirmed: z.boolean(), message: z.string() }), { ...json({}), signal: AbortSignal.timeout(45_000) }),
};
