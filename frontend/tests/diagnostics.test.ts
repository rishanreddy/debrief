import { describe, expect, it } from 'vitest';
import { componentSeverity, findingSchema, reportSchema } from '../src/types/diagnostics';

const finding = findingSchema.parse({ id: 'can-loss', component_id: 'intake_motor', severity: 'critical',
  title: 'Demo CAN loss', description: 'Simulated communication loss.', timestamp_seconds: 2,
  evidence: ['Simulated missing heartbeat'], recommended_checks: ['Check CAN wiring'], source: 'demo' });
const report = { id: 'report', mode: 'demo', scenario_id: 'motor_disconnect',
  generated_at: '2026-10-13T10:00:00Z', status: 'critical', findings: [finding] };

describe('diagnostic contract and visual severity', () => {
  it('validates structured demo reports', () => expect(reportSchema.parse(report).findings[0]?.source).toBe('demo'));
  it('rejects unsupported severity and negative timestamps', () => {
    expect(() => findingSchema.parse({ ...finding, severity: 'fatal' })).toThrow();
    expect(() => findingSchema.parse({ ...finding, timestamp_seconds: -1 })).toThrow();
  });
  it('rejects inconsistent report status, sources, and duplicate findings', () => {
    expect(() => reportSchema.parse({ ...report, status: 'healthy' })).toThrow();
    expect(() => reportSchema.parse({ ...report, mode: 'robot_analysis' })).toThrow();
    expect(() => reportSchema.parse({ ...report, findings: [finding, finding] })).toThrow();
  });
  it('prioritizes critical over warning and clears severity when findings are reset', () => {
    const warning = findingSchema.parse({ ...finding, id: 'warning', severity: 'warning' });
    expect(componentSeverity([warning, finding], 'intake_motor')).toBe('critical');
    expect(componentSeverity([warning], 'intake_motor')).toBe('warning');
    expect(componentSeverity([finding], 'drive_encoder')).toBeNull();
    expect(componentSeverity([], 'intake_motor')).toBeNull();
  });
});
