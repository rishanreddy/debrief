/** Quest 2 targets 72 Hz. A frame later than 1.5 budgets is one the person may notice. */
export const DEFAULT_REFRESH_HZ = 72;
const LATE_FRAME = 1.5;

export interface FrameSummary {
  seconds: number;
  median_fps: number;
  p95_frame_ms: number;
  missed_frame_percent: number;
}

const round = (value: number, places = 1) => Math.round(value * 10 ** places) / 10 ** places;

function percentile(sorted: number[], fraction: number): number {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1));
  return sorted[index] ?? 0;
}

/**
 * Collects the time between presented frames. The first seconds after entering VR are skipped
 * because shader compilation and the session start are not what a person lives with.
 */
export class FrameSampler {
  private readonly frames: number[] = [];
  private elapsed = 0;

  constructor(
    private readonly refreshHz: number | null = null,
    private readonly warmupMs = 3000,
    private readonly durationMs = 60_000,
  ) {}

  get budgetMs(): number { return 1000 / (this.refreshHz ?? DEFAULT_REFRESH_HZ); }
  get recordedSeconds(): number { return Math.max(0, this.elapsed - this.warmupMs) / 1000; }
  get done(): boolean { return this.elapsed - this.warmupMs >= this.durationMs; }

  /** Returns false once enough has been recorded. Ignores gaps that are not frames, such as a paused tab. */
  push(deltaMs: number): boolean {
    if (this.done) return false;
    if (!Number.isFinite(deltaMs) || deltaMs <= 0 || deltaMs > 1000) return true;
    this.elapsed += deltaMs;
    if (this.elapsed > this.warmupMs) this.frames.push(deltaMs);
    return !this.done;
  }

  /** Needs at least `minimumSeconds` of real frames, otherwise there is nothing fair to report. */
  summary(minimumSeconds = 15): FrameSummary | null {
    if (this.recordedSeconds < minimumSeconds || this.frames.length < 30) return null;
    const sorted = [...this.frames].sort((a, b) => a - b);
    const late = this.frames.filter(delta => delta > this.budgetMs * LATE_FRAME).length;
    return {
      seconds: round(this.recordedSeconds),
      median_fps: round(1000 / percentile(sorted, 0.5)),
      p95_frame_ms: round(percentile(sorted, 0.95)),
      missed_frame_percent: round(late / this.frames.length * 100),
    };
  }
}
