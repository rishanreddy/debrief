import { describe, expect, it } from 'vitest';
import { FrameSampler } from '../src/aframe/questCheck';
import { QUEST_BUDGET, contextMargin, exceedsQuestBudget, nearbyItems, type Bounds } from '../src/aframe/nearby';

function record(sampler: FrameSampler, seconds: number, frameMs: number, every?: { n: number; ms: number }) {
  let count = 0;
  for (let elapsed = 0; elapsed < seconds * 1000; count++) {
    const ms = every && count % every.n === 0 ? every.ms : frameMs;
    sampler.push(ms); elapsed += ms;
  }
}

describe('the headset frame check', () => {
  it('reports a steady 72 Hz headset as 72 frames a second with nothing late', () => {
    const sampler = new FrameSampler(72);
    record(sampler, 30, 1000 / 72);
    const summary = sampler.summary();
    expect(summary?.median_fps).toBeCloseTo(72, 0);
    expect(summary?.missed_frame_percent).toBe(0);
    expect(summary?.seconds).toBeGreaterThan(25);
  });

  it('counts frames later than one and a half budgets, and shows the slow tail', () => {
    const sampler = new FrameSampler(72);
    record(sampler, 30, 1000 / 72, { n: 10, ms: 40 });
    const summary = sampler.summary();
    expect(summary?.missed_frame_percent).toBeGreaterThan(8);
    expect(summary?.missed_frame_percent).toBeLessThan(14);
    expect(summary?.p95_frame_ms).toBe(40);
  });

  it('does not count the first seconds, which include starting the session', () => {
    const sampler = new FrameSampler(72);
    record(sampler, 3, 200);
    record(sampler, 20, 1000 / 72);
    expect(sampler.summary()?.missed_frame_percent).toBe(0);
  });

  it('says nothing until it has seen enough to be fair', () => {
    const sampler = new FrameSampler(72);
    record(sampler, 8, 1000 / 72);
    expect(sampler.summary()).toBeNull();
  });

  it('stops after the recording length and ignores pauses that are not frames', () => {
    const sampler = new FrameSampler(72, 0, 5000);
    sampler.push(60_000);
    sampler.push(Number.NaN);
    sampler.push(-5);
    expect(sampler.recordedSeconds).toBe(0);
    record(sampler, 6, 1000 / 72);
    expect(sampler.done).toBe(true);
    expect(sampler.push(14)).toBe(false);
  });

  it('judges lateness against 72 Hz when the headset does not report its refresh rate', () => {
    expect(new FrameSampler(null).budgetMs).toBeCloseTo(13.89, 1);
    expect(new FrameSampler(90).budgetMs).toBeCloseTo(11.11, 1);
  });
});

describe('a model that is too heavy for a Quest 2', () => {
  it('uses Meta’s published budget for Quest 2', () => {
    expect(QUEST_BUDGET).toEqual({ triangles: 750_000, drawCalls: 100 });
    expect(exceedsQuestBudget(3_113_904, 878)).toBe(true);
    expect(exceedsQuestBudget(500_000, 90)).toBe(false);
    expect(exceedsQuestBudget(500_000, 101)).toBe(true);
    expect(exceedsQuestBudget(750_001, 10)).toBe(true);
  });

  it('keeps the parts around an issue, and leaves out distant ones', () => {
    const robot = new Map<string, Bounds>([
      ['motor', [0, 0, 0, 0.2, 0.2, 0.2]],
      ['bracket beside it', [0.25, 0, 0, 0.4, 0.2, 0.2]],
      ['bolt on the bracket', [0.3, 0.1, 0.1, 0.32, 0.12, 0.12]],
      ['far bumper', [1.8, 0, 0, 2.1, 0.1, 0.5]],
    ]);
    const whole: Bounds = [0, 0, 0, 2.1, 0.5, 0.5];
    expect(contextMargin(whole)).toBeCloseTo(0.525);
    const near = nearbyItems(robot, robot.get('motor') ?? whole, contextMargin(whole));
    expect(near).toEqual(['motor', 'bracket beside it', 'bolt on the bracket']);
    expect(nearbyItems(robot, robot.get('motor') ?? whole, 0)).toEqual(['motor']);
    expect(nearbyItems(robot, robot.get('far bumper') ?? whole, contextMargin(whole))).toEqual(['far bumper']);
  });
});
