import { describe, expect, it } from 'vitest';
import { vrTextPages } from '../src/aframe/vrText';

describe('text on the VR panel', () => {
  it('retains the last evidence reference and every check across bounded pages', () => {
    const value = Array.from({ length: 85 }, (_, index) => `Record ${index}: check the connector and compare the recorded voltage.`).join('\n');
    const pages = vrTextPages(value);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.at(-1)).toContain('Record 84:');
    expect(pages.join('').replace(/\s/g, '')).toBe(value.replace(/\s/g, ''));
    for (const page of pages) {
      expect(page.split('\n').length).toBeLessThanOrEqual(12);
      for (const line of page.split('\n')) expect(Array.from(line).length).toBeLessThanOrEqual(48);
    }
  });

  it('wraps long signal paths and Unicode without losing or splitting a code point', () => {
    const value = `Observation\n${'sensor/電圧/🔧'.repeat(100)}\nFinal evidence record`;
    const pages = vrTextPages(value);
    expect(pages.join('').replace(/\s/g, '')).toBe(value.replace(/\s/g, ''));
    for (const page of pages) for (const line of page.split('\n')) {
      expect(Array.from(line).length).toBeLessThanOrEqual(48);
      expect(line).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
    }
  });
});
