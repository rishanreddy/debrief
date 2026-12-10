import { describe, expect, it } from 'vitest';
import fixture from './fixtures/analysis-report.json';
import { analysisReportSchema, suggestedPartSchema } from '../src/types/analysis';
import { componentMapSchema } from '../src/types/viewer';
import { componentSeverity } from '../src/types/diagnostics';
import { sceneReport } from '../src/services/sceneReport';
import { reportMapping } from '../src/services/sceneMappings';

const report = analysisReportSchema.parse(fixture);

describe('real report and viewer boundary', () => {
  it('accepts the shared backend-produced report and original source references', () => {
    expect(report.sample_data).toBe(true);
    expect(report.findings.every(finding => finding.evidence.length > 0)).toBe(true);
  });
  it('highlights only confirmed components while retaining unmapped findings', () => {
    const scene = sceneReport(report, true, null);
    expect(componentSeverity(scene.findings, 'intake_controller')).toBe('warning');
    expect(scene.findings.some(finding => finding.component_id === null)).toBe(true);
  });
  it('clears specific highlighting when the model or assignments are stale', () => {
    const scene = sceneReport(report, false, null);
    expect(scene.findings.every(finding => finding.component_id === null)).toBe(true);
    expect(scene.findings.length).toBe(report.findings.length);
  });
  it('filters highlights by recorded time without calling an empty interval healthy', () => {
    expect(sceneReport(report, true, 0).status).toBe('unassessed');
    expect(sceneReport(report, true, 0).findings).toEqual([]);
    expect(sceneReport(report, true, 4_500_000).findings).toHaveLength(1);
  });
  it('rejects malformed report references at the browser boundary', () => {
    expect(analysisReportSchema.safeParse({ ...fixture, source_sha256: null }).success).toBe(false);
  });
  it('previews a verified AI candidate with a different severity and never changes the original mapping', () => {
    const part = suggestedPartSchema.parse({ id: 'ai_node_7', name: 'Intake controller', assembly: 'Robot / Intake',
      node_id: 7, placeholder_paths: [], kind: 'electronics' as const, count: 1, signal_id: 2, explanation: 'Names match the intake subsystem.', confidence: 'uncertain' });
    const suggested = { ...report, revision: null, model_context: { fingerprint: 'a'.repeat(64), kind: 'cad' as const,
      parts: [part], total_parts: 1, limitation: null, outline: [] }, findings: report.findings.map(finding => ({ ...finding, components: [], suggested_parts: [part] })) };
    const map = componentMapSchema.parse({ version: 1, model_rotation_degrees: [0, 0, 0], components: [], cad_hierarchy_key: 'original-hierarchy' });
    const nodes = [{ sourceNodeId: 7, name: 'Intake_controller', path: 'Original/Intake_controller', isMesh: true, componentIds: [], depth: 1 }];
    const current = reportMapping({ report: suggested, map, nodes, kind: 'cad', fingerprint: 'a'.repeat(64) });
    expect(current.map.components[0]?.cad_paths).toEqual(['Original/Intake_controller']);
    expect(map.components).toEqual([]);
    const preview = sceneReport(suggested, current.confirmed, null, current.suggested);
    expect(preview.findings.every(finding => finding.component_id === part.id && finding.severity === 'info')).toBe(true);
    expect(preview.findings[0]?.description).toContain('Not confirmed');
    const stale = reportMapping({ report: suggested, map, nodes, kind: 'cad', fingerprint: 'b'.repeat(64) });
    expect(stale.map.components).toEqual([]);
    expect(sceneReport(suggested, false, null, stale.suggested).findings.every(finding => finding.component_id === null)).toBe(true);
  });
});
