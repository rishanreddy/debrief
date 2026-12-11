import type { AnalysisReport, SuggestedPart } from '../types/analysis';
import type { ComponentMap, ModelKind, NodeInfo, RobotComponent } from '../types/viewer';

export function partPaths(part: SuggestedPart, nodes: NodeInfo[], kind: ModelKind): string[] {
  return kind === 'cad' ? nodes.filter(node => node.sourceNodeId === part.node_id).map(node => node.path)
    : part.placeholder_paths.filter(path => nodes.some(node => node.path === path));
}

export function reportMapping({ report, map, nodes, kind, fingerprint }: {
  report: AnalysisReport; map: ComponentMap; nodes: NodeInfo[]; kind: ModelKind; fingerprint: string;
}) {
  const confirmed = Boolean(report.revision && report.revision.model_fingerprint === fingerprint
    && report.revision.hierarchy_key === (map.cad_hierarchy_key ?? 'placeholder'));
  const suggested = report.model_context?.fingerprint === fingerprint && report.model_context.kind === kind;
  const components: RobotComponent[] = confirmed && report.revision ? report.revision.components.map(item => ({
    ...item, subsystem: 'Robot', description: 'Confirmed for this saved report.', mapping_note: 'Confirmed assignment.',
  })) : map.components.filter(item => !item.id.startsWith('ai_'));
  const suggestions = new Map(report.findings.flatMap(finding => finding.suggested_parts).map(part => [part.id, part]));
  if (suggested) for (const part of suggestions.values()) {
    const paths = partPaths(part, nodes, kind);
    if (!paths.length) continue;
    components.push({ id: part.id, name: part.name, subsystem: 'AI-suggested location', description: part.explanation,
      mapping_note: 'AI suggestion. Confirm the physical association.', cad_paths: kind === 'cad' ? paths : [], placeholder_paths: kind === 'placeholder' ? paths : [] });
  }
  return { map: { ...map, components }, confirmed, suggested };
}
