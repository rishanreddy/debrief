import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import { analysisApi } from '../services/analysis';

/** The chart paints on a canvas, which cannot read CSS variables, so the tokens are resolved to real colours. */
function palette() {
  const probe = document.createElement('span');
  probe.style.display = 'none';
  document.body.append(probe);
  const read = (token: string) => { probe.style.color = `var(${token})`; return getComputedStyle(probe).color; };
  const colors = { line: read('--primary'), axis: read('--muted-foreground'), grid: read('--border') };
  probe.remove();
  return colors;
}

export function SignalTrend({ sessionId, signalId }: { sessionId: string; signalId: number }) {
  const host = useRef<HTMLDivElement>(null);
  const [theme, setTheme] = useState(0);
  const series = useQuery({ queryKey: ['signal-series', sessionId, signalId], queryFn: ({ signal }) => analysisApi.series(sessionId, signalId, signal) });
  // Redraw in the new colours when the computer's or the person's light or dark choice changes.
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const changed = () => setTheme(value => value + 1);
    media.addEventListener('change', changed);
    const watcher = new MutationObserver(changed);
    watcher.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => { media.removeEventListener('change', changed); watcher.disconnect(); };
  }, []);
  useEffect(() => {
    if (!host.current || !series.data || series.data.points.length < 2) return;
    const container = host.current;
    const points = series.data.points;
    const colors = palette();
    const axis = { stroke: colors.axis, grid: { stroke: colors.grid, width: 1 }, ticks: { stroke: colors.grid, width: 1 } };
    const plot = new uPlot({ width: container.clientWidth, height: 190,
      scales: { x: { time: false } },
      series: [{ label: 'Robot time (s)' }, { label: series.data.signal.unit ?? 'Recorded value', stroke: colors.line, width: 2 }],
      axes: [axis, { ...axis, size: 52 }],
    }, [points.map(point => point.timestamp_us / 1_000_000), points.map(point => point.value)], container);
    const observer = new ResizeObserver(() => plot.setSize({ width: container.clientWidth, height: 190 }));
    observer.observe(container);
    return () => { observer.disconnect(); plot.destroy(); };
  }, [series.data, theme]);
  return <figure className="signal-trend" aria-label="Signal trend">
    <div ref={host} aria-hidden="true" />
    <figcaption className="log-hint">{series.isPending ? 'Loading the chart...' : series.error ? 'The chart is unavailable. Use the readings and source records below.' : series.data?.limitation ?? (series.data && series.data.points.length < 2 ? 'Not enough numeric readings for a chart.' : 'Robot time in seconds. Exact readings are in the table below.')}</figcaption>
  </figure>;
}
