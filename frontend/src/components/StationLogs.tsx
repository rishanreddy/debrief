import { useState } from 'react';
import { Radio } from 'lucide-react';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import type { IntakeControls } from '../hooks/useIntake';
import { logsApi } from '../services/logs';
import { startedAt } from '../types/logs';
import { Button } from './ui/button';

const FIRST = 3, MORE = 20;

/** The Driver Station's logs on this computer. A log appears here by itself shortly after a match. */
export function useStationLogs(enabled: boolean) {
  const [limit, setLimit] = useState(FIRST);
  const logs = useQuery({ queryKey: ['station-logs', limit], enabled, queryFn: ({ signal }) => logsApi.station(limit, signal),
    placeholderData: keepPreviousData, refetchInterval: 10_000 });
  return { items: logs.data?.items ?? [], more: logs.data?.more ?? false, showMore: () => setLimit(value => Math.min(200, value + MORE)), full: limit >= 200 };
}

/** New logs, newest first, so the one from the match that just ended is one click away. */
export function StationLogs({ logs, intake }: { logs: ReturnType<typeof useStationLogs>; intake: IntakeControls }) {
  if (!logs.items.length) return null;
  return <section className="log-history station-logs" aria-labelledby="station-logs-title">
    <h2 id="station-logs-title"><Radio aria-hidden="true" />New from the Driver Station</h2>
    <ul>{logs.items.map((item, index) => {
      const file = item.name.replace(/\.dsevents$/i, '');
      const time = item.started_at ? startedAt(item.started_at) : null;
      const id = `station-log-${index}`;
      return <li key={item.name} className="log-history-row">
        <div className="station-log"><span id={id}>{item.title ?? file}<small>{[time, item.title ? file : null].filter(Boolean).join(' · ')}</small></span></div>
        <Button size="sm" variant={index === 0 ? 'default' : 'outline'} aria-describedby={id} disabled={intake.busy} onClick={() => intake.openStation(item.name)}>Check this log</Button>
      </li>;
    })}</ul>
    {logs.more && !logs.full && <div><Button variant="ghost" size="sm" className="-ml-2" onClick={logs.showMore}>Show older logs</Button></div>}
  </section>;
}
