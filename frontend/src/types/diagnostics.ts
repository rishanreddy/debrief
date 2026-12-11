import { z } from 'zod';

const severitySchema = z.enum(['info', 'warning', 'critical']);
export type Severity = z.infer<typeof severitySchema>;
export const findingSchema = z.object({
  id: z.string().min(1),
  component_id: z.string().regex(/^[a-z][a-z0-9_]*$/),
  severity: severitySchema,
  title: z.string().min(1),
  description: z.string().min(1),
  timestamp_seconds: z.number().finite().nonnegative(),
  evidence: z.array(z.string()).min(1),
  recommended_checks: z.array(z.string()).min(1),
  source: z.enum(['demo', 'robot_analysis']),
});
export type Finding = z.infer<typeof findingSchema>;
export const reportSchema = z.object({
  id: z.string(),
  mode: z.enum(['demo', 'robot_analysis']),
  scenario_id: z.string().nullable(),
  generated_at: z.iso.datetime({ offset: true }),
  status: z.enum(['healthy', 'warning', 'critical']),
  findings: z.array(findingSchema),
}).superRefine((report, context) => {
  const status = report.findings.some(finding => finding.severity === 'critical') ? 'critical'
    : report.findings.some(finding => finding.severity === 'warning') ? 'warning' : 'healthy';
  if (status !== report.status) context.addIssue({ code: 'custom', message: 'Inconsistent diagnostic status' });
  if (report.findings.some(finding => finding.source !== report.mode)) {
    context.addIssue({ code: 'custom', message: 'Inconsistent diagnostic source' });
  }
  if (new Set(report.findings.map(finding => finding.id)).size !== report.findings.length) {
    context.addIssue({ code: 'custom', message: 'Duplicate finding IDs' });
  }
});
export type DiagnosticReport = z.infer<typeof reportSchema>;
export type SceneReport = Omit<DiagnosticReport, 'status' | 'findings'> & {
  status: DiagnosticReport['status'] | 'unassessed';
  findings: (Omit<Finding, 'component_id'> & { component_id: string | null })[];
};
export const scenarioSchema = z.object({
  id: z.string(), name: z.string(), description: z.string(),
  severity: severitySchema.nullable(), component_ids: z.array(z.string()), source: z.literal('demo'),
});
export type DemoScenario = z.infer<typeof scenarioSchema>;
export const healthSchema = z.object({
  status: z.literal('ok'), app: z.string(), version: z.string(), mode: z.literal('demo'),
});

export function componentSeverity(findings: { component_id: string | null; severity: Severity }[], componentId: string): Severity | null {
  const matched = findings.filter(finding => finding.component_id === componentId);
  if (matched.some(finding => finding.severity === 'critical')) return 'critical';
  if (matched.some(finding => finding.severity === 'warning')) return 'warning';
  return matched.length ? 'info' : null;
}
