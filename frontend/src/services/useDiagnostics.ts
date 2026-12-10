import { useCallback, useEffect, useRef, useState } from 'react';
import type { DemoScenario, DiagnosticReport } from '../types/diagnostics';
import type { ConnectionState } from '../types/viewer';
import { api } from './api';

export function useDiagnostics(enabled = true) {
  const [report, setReport] = useState<DiagnosticReport | null>(null);
  const [scenarios, setScenarios] = useState<DemoScenario[]>([]);
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(false);
  const polling = useRef(false);
  const mutating = useRef(false);
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    if (polling.current || mutating.current) return;
    polling.current = true;
    const current = ++generation.current;
    try {
      const [, nextReport, available] = await Promise.all([api.health(), api.diagnostics(), api.scenarios()]);
      if (!mounted.current || current !== generation.current) return;
      setReport(previous => previous?.id === nextReport.id ? previous : nextReport);
      setScenarios(previous => JSON.stringify(previous) === JSON.stringify(available) ? previous : available);
      setConnection('connected'); setError(null);
    } catch (failure) {
      if (mounted.current && current === generation.current) {
        setConnection('disconnected');
        setError(failure instanceof Error ? failure.message : 'Could not reach the diagnostic server.');
      }
    } finally {
      polling.current = false;
      if (mounted.current && current === generation.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    mounted.current = true; void refresh();
    const interval = window.setInterval(() => { void refresh(); }, 10_000);
    const onFocus = () => { void refresh(); };
    window.addEventListener('focus', onFocus);
    return () => {
      mounted.current = false; ++generation.current; window.clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [enabled, refresh]);

  const activate = useCallback(async (id: string): Promise<DiagnosticReport | null> => {
    if (mutating.current) return null;
    mutating.current = true; setBusy(true); setError(null);
    const current = ++generation.current;
    try {
      if (id === 'healthy') await api.reset(); else await api.activate(id);
      const nextReport = await api.diagnostics();
      if (!mounted.current || current !== generation.current) return null;
      setReport(nextReport); setConnection('connected');
      return nextReport;
    } catch (failure) {
      if (mounted.current && current === generation.current) {
        setConnection('disconnected');
        setError(failure instanceof Error ? failure.message : 'The demonstration could not be activated.');
      }
      return null;
    } finally {
      mutating.current = false;
      if (mounted.current && current === generation.current) setBusy(false);
    }
  }, []);

  return { report, scenarios, connection, busy, error, refresh, activate };
}
