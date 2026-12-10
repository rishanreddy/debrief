import type { AnalysisReport } from '../types/analysis';
import type { SceneReport } from '../types/diagnostics';

export function sceneReport(report: AnalysisReport, mappingsCurrent: boolean, atTime: number | null, suggestionsCurrent = false): SceneReport {
  const findings = report.findings.filter(item => atTime === null || item.start_us <= atTime && item.end_us >= atTime);
  return {
    id: report.id, mode: 'robot_analysis', scenario_id: null, generated_at: report.created_at,
    status: findings.some(item => item.severity === 'critical') ? 'critical' : findings.length ? 'warning' : 'unassessed',
    findings: findings.flatMap<SceneReport['findings'][number]>(finding => {
      const base: Omit<SceneReport['findings'][number], 'component_id'> = { id: finding.id, severity: finding.severity, title: finding.title,
        description: ['Recorded observation', finding.observation,
          ...(finding.hypotheses.length ? ['Possible causes, unverified', ...finding.hypotheses] : []),
          ...(finding.limitations.length ? ['Missing data and limits', ...finding.limitations] : [])].join('\n\n'),
        timestamp_seconds: finding.start_us / 1_000_000, evidence: finding.evidence.map(ref => `Record ${ref.ordinal}: ${ref.signal_name} = ${ref.value}`),
        recommended_checks: finding.recommended_checks, source: 'robot_analysis' };
      return mappingsCurrent && finding.components.length > 0
        ? finding.components.map(component => ({ ...base, id: `${finding.id}::${component.id}`, component_id: component.id }))
        : suggestionsCurrent && finding.suggested_parts.length > 0
          ? finding.suggested_parts.map(part => ({ ...base, id: `${finding.id}::${part.id}`, component_id: part.id, severity: 'info',
            title: `Possible location: ${finding.title}`, description: `AI-suggested location. Not confirmed.\n\n${part.explanation}\n\n${base.description}` }))
          : [{ ...base, component_id: null }];
    }),
  };
}
