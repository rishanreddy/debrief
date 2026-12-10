import { Activity, CircleCheck, Clock3, ClipboardCheck, FileCheck2, ShieldCheck, TriangleAlert } from 'lucide-react';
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
    <div className={`health-block ${status}`} aria-live="polite">
      <div className="health-icon">{status === 'healthy' ? <ShieldCheck size={27} /> : <TriangleAlert size={27} />}</div>
      <div><p>Robot health</p><h3>{connection === 'disconnected' ? 'Report unavailable' : status === 'healthy' ? 'All systems healthy'
        : status === 'critical' ? 'Critical fault detected' : status === 'warning' ? 'Inspection recommended' : 'Connecting...'}</h3></div>
    </div>
    <div className="diagnostic-counts"><div><span className={report?.findings.length ? 'text-amber-300' : ''}>{report?.findings.length ?? '—'}</span><p>Active faults</p></div>
      <div><span className="critical-number">{report ? report.findings.filter(finding => finding.severity === 'critical').length : '—'}</span><p>Critical</p></div>
      <div><span>{report ? report.findings.filter(finding => finding.severity === 'warning').length : '—'}</span><p>Warnings</p></div></div>
    {connection === 'disconnected' && <div className="stale-note" role="status">The backend is offline. Any visible findings are the last received demo report.</div>}
    {report && report.findings.length > 0 ? <>
      <div className="diagnostic-section-title">Active findings <span>Simulated</span></div>
      <FaultList findings={report.findings} selectedId={active?.id ?? null} onSelect={onFault} />
      {active && <div className="fault-detail" aria-live="polite">
        <div className="flex items-center justify-between gap-2"><span className={`severity-tag ${active.severity}`}>{active.severity}</span>
          <span className="timestamp"><Clock3 size={12} /> {active.timestamp_seconds.toFixed(1)}s in demo log</span></div>
        <p className="fault-description">{active.description}</p>
        <h4><FileCheck2 size={15} /> Simulated evidence</h4><ul className="evidence-list">{active.evidence.map(line => <li key={line}>{line}</li>)}</ul>
        <h4><ClipboardCheck size={15} /> Recommended checks</h4>
        <ol className="checks-list">{active.recommended_checks.map(check => <li key={check}>{check}</li>)}</ol>
      </div>}
    </> : <div className="healthy-empty"><div className="empty-robot"><CircleCheck size={37} /></div>
      <h3>{report ? 'Ready for inspection' : 'Waiting for the backend'}</h3>
      <p>{report ? 'Your demonstration robot has no active faults. Select a component or simulate a failure to begin.'
        : 'Start FastAPI to load the simulated diagnostic report.'}</p>
      <div className="empty-check"><CircleCheck size={14} /> Component selection ready</div>
      <div className="empty-check"><CircleCheck size={14} /> Desktop and VR share diagnostics</div>
    </div>}
    <div className="report-footer"><Clock3 size={13} /><span>{report ? `Updated ${new Date(report.generated_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
      : 'No report received'}</span><span>REST API</span></div>
  </aside>;
}
