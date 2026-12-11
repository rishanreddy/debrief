import { Activity, Clock3, ClipboardCheck, FileCheck2, ShieldCheck, TriangleAlert } from 'lucide-react';
import type { DiagnosticReport } from '../types/diagnostics';
import type { ConnectionState } from '../types/viewer';
import { FaultList } from './FaultList';

export function DiagnosticPanel({ report, connection, selectedFaultId, onFault }: {
  report: DiagnosticReport | null; connection: ConnectionState; selectedFaultId: string | null; onFault: (id: string) => void;
}) {
  const active = report?.findings.find(finding => finding.id === selectedFaultId) ?? report?.findings[0];
  const status = report?.status ?? 'connecting';
  return <aside className="diagnostic-panel panel" aria-label="Diagnostics">
    <div className="panel-heading"><div className="flex items-center gap-2"><Activity size={18} /><h2>Diagnostics</h2></div>
      <span className="demo-label">Demo data</span></div>
    {Boolean(report?.findings.length) && <div className={`health-block ${status}`} aria-live="polite">
      <div className="health-icon">{status === 'healthy' ? <ShieldCheck size={27} /> : <TriangleAlert size={27} />}</div>
      <div><p>Robot health</p><h3>{connection === 'disconnected' ? 'Report unavailable' : status === 'healthy' ? 'All systems healthy'
        : status === 'critical' ? 'Critical fault detected' : status === 'warning' ? 'Inspection recommended' : 'Connecting...'}</h3></div>
    </div>}
    {connection === 'disconnected' && <div className="stale-note" role="status">The backend is offline. Any visible findings are the last received demo report.</div>}
    {report && report.findings.length > 0 ? <>
      <div className="diagnostic-section-title">Active findings <span>Simulated</span></div>
      <FaultList findings={report.findings} selectedId={active?.id ?? null} onSelect={onFault} />
      {active && <div className="fault-detail" aria-live="polite">
        <div className="flex items-center justify-between gap-2"><span className={`severity-tag ${active.severity}`}>{active.severity}</span>
          <span className="timestamp"><Clock3 size={12} /> {active.timestamp_seconds.toFixed(1)}s in demo log</span></div>
        <p className="fault-description">{active.description}</p>
        <details><summary><FileCheck2 size={15} />Why this was flagged</summary><ul className="evidence-list">{active.evidence.map(line => <li key={line}>{line}</li>)}</ul></details>
        <h4><ClipboardCheck size={15} /> Recommended checks</h4>
        <ol className="checks-list">{active.recommended_checks.map(check => <li key={check}>{check}</li>)}</ol>
      </div>}
    </> : <div className="healthy-empty">
      <h3>{report ? 'Start with a robot log' : 'Connecting to Debrief'}</h3>
      <p>{report ? 'Open a log on the Robot logs page to review potential problems. Demo problems let you practice here.'
        : 'Keep Debrief open while you use it.'}</p>
    </div>}
  </aside>;
}
