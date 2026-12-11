/**
 * Meta's published guidance for Meta Quest 2: fewer than 100 draw calls and 750 thousand
 * triangles per frame, at a 72 Hz target. A model beyond either starts a headset view on the
 * parts around the issue. Nothing is simplified or removed; the whole robot is one button away.
 */
export const QUEST_BUDGET = { triangles: 750_000, drawCalls: 100 } as const;

/** [minX, minY, minZ, maxX, maxY, maxZ] in the robot's own space. */
export type Bounds = readonly [number, number, number, number, number, number];

export function exceedsQuestBudget(triangles: number, drawCalls: number): boolean {
  return triangles > QUEST_BUDGET.triangles || drawCalls > QUEST_BUDGET.drawCalls;
}

function overlaps(a: Bounds, b: Bounds): boolean {
  return a[0] <= b[3] && a[3] >= b[0] && a[1] <= b[4] && a[4] >= b[1] && a[2] <= b[5] && a[5] >= b[2];
}

/** Everything whose bounds touch the focus bounds grown by `margin` on every side. */
export function nearbyItems<T>(items: ReadonlyMap<T, Bounds>, focus: Bounds, margin: number): T[] {
  const area: Bounds = [focus[0] - margin, focus[1] - margin, focus[2] - margin,
    focus[3] + margin, focus[4] + margin, focus[5] + margin];
  const near: T[] = [];
  for (const [item, bounds] of items) if (overlaps(bounds, area)) near.push(item);
  return near;
}

/** A quarter of the robot's longest side keeps the neighbours that give an issue its context. */
export function contextMargin(whole: Bounds): number {
  return Math.max(whole[3] - whole[0], whole[4] - whole[1], whole[5] - whole[2]) / 4;
}
