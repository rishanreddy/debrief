import { ChevronRight, CircleAlert, TriangleAlert } from 'lucide-react';
import type { Finding } from '../types/diagnostics';

export function FaultList({ findings, selectedId, onSelect }: {
  findings: Finding[]; selectedId: string | null; onSelect: (id: string) => void;
}) {
  return <div className="fault-list" aria-label="Active simulated faults">{findings.map(finding =>
    <button key={finding.id} className={`fault-item ${finding.severity} ${selectedId === finding.id ? 'active' : ''}`}
      aria-pressed={selectedId === finding.id} onClick={() => onSelect(finding.id)}>
      {finding.severity === 'critical' ? <CircleAlert size={19} /> : <TriangleAlert size={19} />}
      <span><strong>{finding.title}</strong><small>{finding.component_id} <span className="fault-time">{finding.timestamp_seconds.toFixed(1)}s</span></small></span>
      <ChevronRight size={16} />
    </button>)}</div>;
}
