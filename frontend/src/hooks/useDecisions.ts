import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { analysisApi } from '../services/analysis';
import { latestReviews, setAside, type FindingReview } from '../lib/decisions';

/** Which findings of a report a person set aside as "not a problem", and the way to change that. */
export function useDecisions(reportId: string) {
  const client = useQueryClient();
  const reviews = useQuery({ queryKey: ['reviews', reportId], queryFn: ({ signal }) => analysisApi.reviews(reportId, signal) });
  const aside = useMemo(() => setAside(reviews.data), [reviews.data]);
  const decide = useMutation({
    // The saved note travels with the decision, so setting a problem aside never hides what was written.
    mutationFn: ({ findingId, problem, note }: { findingId: string; problem: boolean; note?: string }) => {
      const savedNote = note !== undefined ? note : (latestReviews(reviews.data).get(findingId)?.note ?? '');
      return analysisApi.review(reportId, findingId, {
        status: problem ? 'unresolved' : 'dismissed', note: savedNote,
      });
    },
    onSuccess: saved => {
      client.setQueryData<FindingReview[]>(['reviews', reportId], previous => [...(previous ?? []), saved]);
      void client.invalidateQueries({ queryKey: ['headset-reports'] });
    },
  });
  return { reviews, aside, decide };
}
