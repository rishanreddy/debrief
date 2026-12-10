import { describe, expect, it } from 'vitest';
import { keptFindings, setAside, type FindingReview } from '../src/lib/decisions';

function review(finding_id: string, status: FindingReview['status']): FindingReview {
  return { id: crypto.randomUUID(), report_id: crypto.randomUUID(), finding_id, created_at: new Date().toISOString(), status, note: '' };
}

describe('problem decisions', () => {
  it('uses the latest review of each finding', () => {
    const reviews = [review('a', 'dismissed'), review('b', 'dismissed'), review('a', 'unresolved'), review('c', 'confirmed')];
    expect([...setAside(reviews)]).toEqual(['b']);
    expect(setAside(undefined).size).toBe(0);
  });

  it('leaves set-aside findings out without changing the saved report', () => {
    const report = { id: 'r', findings: [{ id: 'a' }, { id: 'b' }] };
    expect(keptFindings(report, new Set(['b'])).findings).toEqual([{ id: 'a' }]);
    expect(report.findings).toHaveLength(2);
    expect(keptFindings(report, new Set())).toBe(report);
  });
});
