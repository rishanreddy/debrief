import type { RealFinding } from '../types/analysis';
import { partLabel } from '../aframe/mapping';

const SEVERITY = { critical: 'Critical', warning: 'Warning', info: 'Review' } as const;

/** Log time as a match clock reads it: 5.2 s, or 18:51.6 past a minute. */
export function clock(us: number): string {
  const tenths = Math.round(us / 100_000);
  if (tenths < 600) return `${(tenths / 10).toFixed(1)} s`;
  const minutes = Math.floor(tenths / 600);
  return `${minutes}:${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}`;
}

/** Where a finding sits on the robot, or why it has no place. */
export function findingPart(finding: RealFinding): string | null {
  const name = finding.components[0]?.name ?? finding.suggested_parts[0]?.name;
  return name ? partLabel(name) : null;
}

/** A finding's number on this report, the same one its balloon carries on the robot. */
export function Balloon({ number, severity, selected = false }: { number: number; severity?: RealFinding['severity']; selected?: boolean }) {
  return <span className="balloon" data-severity={severity} data-selected={selected || undefined} aria-hidden="true">{number}</span>;
}

/**
 * The report's parts list: every finding with its number, severity, where to look, and when it
 * happened, in the order the log recorded them. Choosing one shows it beside the robot.
 */
export function FindingsList({ findings, selectedId, onSelect, aside = [], onRestore }: {
  findings: RealFinding[];
  selectedId: string | undefined;
  onSelect: (id: string) => void;
  aside?: RealFinding[];
  onRestore?: (id: string) => void;
}) {
  const placed = findings.filter(finding => findingPart(finding)).length;
  return <section className="parts-list" aria-label="Findings">
    <p className="parts-list-summary">{placed} of {findings.length} placed on the robot</p>
    <ol>{findings.map((finding, index) => {
      const part = findingPart(finding);
      const selected = finding.id === selectedId;
      return <li key={finding.id}>
        <button type="button" className="parts-list-row" aria-current={selected ? 'true' : undefined} onClick={() => onSelect(finding.id)}>
          <Balloon number={index + 1} severity={finding.severity} selected={selected} />
          <span className="parts-list-text">
            <span className="parts-list-title">{finding.title}</span>
            <span className="parts-list-sub"><span className="severity-word" data-severity={finding.severity}>{SEVERITY[finding.severity]}</span>
              <span className="parts-list-part" data-empty={!part || undefined}>{part ? `Check ${part}` : 'No CAD location'}</span></span>
          </span>
        </button>
      </li>;
    })}</ol>
    {aside.length > 0 && <details className="parts-list-aside"><summary>Not a problem ({aside.length})</summary>
      <ul>{aside.map(finding => <li key={finding.id}><span>{finding.title}</span>
        {onRestore && <button type="button" className="text-link" onClick={() => onRestore(finding.id)}>Restore</button>}</li>)}</ul>
    </details>}
  </section>;
}
