import { describe, expect, it } from 'vitest';
import { clock } from '../src/components/FindingsList';

describe('finding times', () => {
  it('read like a match clock', () => {
    expect(clock(5_197_000)).toBe('5.2 s');
    expect(clock(59_960_000)).toBe('1:00.0');
    expect(clock(1_131_569_000)).toBe('18:51.6');
    expect(clock(61_000_000)).toBe('1:01.0');
  });
});
