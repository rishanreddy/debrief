import type { z } from 'zod';
import type { reviewSchema } from '../types/analysis';

export type FindingReview = z.infer<typeof reviewSchema>;

/** The latest saved review of each finding. Reviews arrive oldest first and are never edited. */
export function latestReviews(reviews: FindingReview[] | undefined): Map<string, FindingReview> {
  return new Map((reviews ?? []).map(review => [review.finding_id, review]));
}

/** Findings a person last marked as not a problem. They stay in the saved report. */
export function setAside(reviews: FindingReview[] | undefined): Set<string> {
  return new Set([...latestReviews(reviews)].filter(([, review]) => review.status === 'dismissed').map(([id]) => id));
}

/** The same report without the findings a person set aside. */
export function keptFindings<T extends { findings: { id: string }[] }>(report: T, aside: ReadonlySet<string>): T {
  return aside.size ? { ...report, findings: report.findings.filter(finding => !aside.has(finding.id)) } : report;
}
