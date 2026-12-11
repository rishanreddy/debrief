import { useEffect, useState } from 'react';
import { HttpAgent } from '@ag-ui/client';
import { useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';

const liveSchema = z.object({
  status: z.string(),
  stage: z.string(),
  completed: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  found: z.array(z.object({
    id: z.string(), title: z.string(), severity: z.enum(['info', 'warning', 'critical']),
    places: z.array(z.string()).default([]),
  })).default([]),
});
export type LiveReview = z.infer<typeof liveSchema>;

/**
 * Follow a running review as an AG-UI run: the server pushes each stage, the problems found so
 * far, and the result, so the page does not ask every second. When the stream ends or cannot
 * start, `streaming` is false and the page goes back to asking.
 */
export function useReviewStream(jobId: string | null, sessionId: string) {
  const client = useQueryClient();
  const [live, setLive] = useState<{ jobId: string; state: LiveReview | null; streaming: boolean } | null>(null);
  useEffect(() => {
    if (!jobId) return;
    let open = true;
    const agent = new HttpAgent({ url: `/api/v1/jobs/${jobId}/agent`, threadId: sessionId });
    const refresh = () => {
      void client.invalidateQueries({ queryKey: ['analysis-jobs', sessionId] });
      void client.invalidateQueries({ queryKey: ['analysis-reports', sessionId] });
    };
    setLive({ jobId, state: null, streaming: true });
    agent.runAgent({}, {
      onStateChanged: ({ state }) => {
        const parsed = liveSchema.safeParse(state);
        if (open && parsed.success) setLive({ jobId, state: parsed.data, streaming: true });
      },
    }).catch(() => { /* A failed review or a dropped stream is read from the saved job instead. */ })
      .finally(() => {
        if (open) setLive(previous => previous?.jobId === jobId ? { ...previous, streaming: false } : previous);
        refresh();
      });
    return () => { open = false; agent.abortRun(); };
  }, [jobId, sessionId, client]);
  return live?.jobId === jobId ? live : null;
}
