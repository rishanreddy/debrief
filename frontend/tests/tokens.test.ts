import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(import.meta.dirname, '../src/styles/tokens.css'), 'utf8');
const PAIR = /^\s*--([a-z0-9-]+): light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\);/gim;

describe('design tokens', () => {
  const pairs = [...css.matchAll(PAIR)].map(([, name, light, dark]) => ({ name, light, dark }));

  it('defines every colour once as a light and dark pair', () => {
    expect(pairs.length).toBeGreaterThan(30);
    expect(new Set(pairs.map(pair => pair.name)).size).toBe(pairs.length);
    for (const { light } of pairs) expect(light).toMatch(/^#[0-9a-f]{6}$/);
    expect(pairs.some(pair => pair.light !== pair.dark)).toBe(true);
  });

  it('draws the robot on light drawing stock, or on a dark bench in the dark theme', () => {
    // WCAG relative luminance.
    const luminance = (hex: string) => {
      const [r = 0, g = 0, b = 0] = [1, 3, 5].map(at => {
        const channel = parseInt(hex.slice(at, at + 2), 16) / 255;
        return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    for (const name of ['stage']) {
      const pair = pairs.find(item => item.name === name);
      expect(pair, name).toBeDefined();
      expect(luminance(pair?.light ?? '#000000')).toBeGreaterThan(0.9);
      expect(luminance(pair?.dark ?? '#ffffff')).toBeLessThan(0.05);
    }
  });
});
