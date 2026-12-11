import { useEffect, useState } from 'react';
import { z } from 'zod';
import type { AnalysisReport } from '../types/analysis';

const draftSchema = z.record(z.string().max(200), z.string().max(2000)).refine(value => Object.keys(value).length <= 100);

function readDrafts(key: string) {
  const empty: Record<string, string> = {};
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw || raw.length > 250_000) return { drafts: empty, available: true };
    const parsed = draftSchema.safeParse(JSON.parse(raw));
    return { drafts: parsed.success ? parsed.data : empty, available: true };
  } catch { return { drafts: empty, available: false }; }
}

// Drafts are scoped to this report and this browser tab. Saving a review is explicit.
export function useReportDrafts(report: AnalysisReport) {
  const key = `robodiag.review-drafts:${report.session_id}:${report.id}`;
  const [initial] = useState(() => readDrafts(key));
  const [drafts, setDrafts] = useState(initial.drafts);
  const [stored, setStored] = useState(initial.available);
  useEffect(() => {
    try {
      const remaining = Object.fromEntries(Object.entries(drafts).filter(([, value]) => value.length > 0));
      if (Object.keys(remaining).length) sessionStorage.setItem(key, JSON.stringify(remaining));
      else sessionStorage.removeItem(key);
      setStored(true);
    } catch { setStored(false); }
  }, [drafts, key]);
  return { drafts, setDrafts, stored };
}

export function clearReportDrafts(sessionId: string) {
  try {
    const prefix = `robodiag.review-drafts:${sessionId}:`;
    const keys = Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index));
    for (const key of keys) if (key?.startsWith(prefix)) sessionStorage.removeItem(key);
  } catch { /* Storage may be unavailable; drafts in that case were never persisted. */ }
}
