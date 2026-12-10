import { createContext, useContext } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { analysisApi } from '../services/analysis';
import type { AIDefault } from '../types/analysis';

/** The connection and model Debrief will use on its own, or the one thing still needed. */
export function useAIDefault() {
  return useQuery({ queryKey: ['ai-default'], queryFn: ({ signal }) => analysisApi.aiDefault(signal), staleTime: 5_000,
    refetchInterval: query => query.state.data?.state === 'unavailable' ? 20_000 : false });
}

/** Everything that moves AI from "not ready" to "ready". Each result replaces the saved default. */
export function useAIActions() {
  const client = useQueryClient();
  const [parameters] = useSearchParams();
  function accept(value: AIDefault) {
    client.setQueryData(['ai-default'], value);
    void client.invalidateQueries({ queryKey: ['ai-connections'] });
    void client.invalidateQueries({ queryKey: ['ai-models'] });
  }
  return {
    // Signing in sits beside the sharing notice, so it also records that permission.
    signIn: useMutation({ mutationFn: (connectionId: string | null) => analysisApi.signIn(connectionId, z.uuid().safeParse(parameters.get('log')).data ?? null, true),
      onSuccess: result => { window.location.assign(result.authorization_url); } }),
    // OpenRouter hands back a key after the person approves Debrief on its site, so nothing is pasted.
    openRouter: useMutation({ mutationFn: () => analysisApi.openRouterSignIn(z.uuid().safeParse(parameters.get('log')).data ?? null, true),
      onSuccess: result => { window.location.assign(result.authorization_url); } }),
    allow: useMutation({ mutationFn: (connectionId: string) => analysisApi.chooseAI({ connection_id: connectionId, allow_review: true }), onSuccess: accept }),
    local: useMutation({ mutationFn: analysisApi.connectLocalAI, onSuccess: accept }),
    choose: useMutation({ mutationFn: analysisApi.chooseAI, onSuccess: accept }),
    accept,
  };
}

/** One AI setup dialog, opened from the header, the first screen, or a log. */
export const AISetupContext = createContext<{ open: () => void }>({ open: () => undefined });
export function useAISetup() { return useContext(AISetupContext); }
