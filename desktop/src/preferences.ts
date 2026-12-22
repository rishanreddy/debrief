/** What the desktop window remembers between launches: its place on screen and the chosen theme. */
import { app, screen, type Rectangle } from 'electron';
import log from 'electron-log/main';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type Theme = 'system' | 'light' | 'dark';
export type Preferences = { theme?: Theme; bounds?: Rectangle; maximized?: boolean };

const DEFAULT_SIZE = { width: 1440, height: 960 };

function file(): string {
  return join(app.getPath('userData'), 'window.json');
}

export function isTheme(value: unknown): value is Theme {
  return value === 'system' || value === 'light' || value === 'dark';
}

function isRectangle(value: unknown): value is Rectangle {
  const box = value as Partial<Rectangle> | null;
  return Boolean(box) && [box?.x, box?.y, box?.width, box?.height].every(Number.isFinite);
}

/** A missing or damaged file only means the window opens as it did the first time. */
export function readPreferences(): Preferences {
  try {
    const saved: unknown = JSON.parse(readFileSync(file(), 'utf8'));
    const { theme, bounds, maximized } = (saved ?? {}) as Record<string, unknown>;
    return {
      theme: isTheme(theme) ? theme : undefined,
      bounds: isRectangle(bounds) ? bounds : undefined,
      maximized: maximized === true,
    };
  } catch {
    return {};
  }
}

export function savePreferences(change: Preferences): void {
  try {
    // Written aside and renamed, so quitting mid-write cannot leave half a file.
    const temporary = `${file()}.tmp`;
    writeFileSync(temporary, JSON.stringify({ ...readPreferences(), ...change }));
    renameSync(temporary, file());
  } catch (error) {
    log.warn('Could not save the window preferences', error);
  }
}

/** Where the window was last, if enough of its title bar is still on a screen; otherwise centred
 * on the main screen and no larger than it. */
export function placement(saved: Rectangle | undefined): Partial<Rectangle> {
  const reachable = saved && screen.getAllDisplays().some(({ workArea: area }) =>
    Math.min(saved.x + saved.width, area.x + area.width) - Math.max(saved.x, area.x) >= 200
    && saved.y >= area.y && saved.y < area.y + area.height - 100);
  if (reachable) return saved;
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  return { width: Math.min(DEFAULT_SIZE.width, width), height: Math.min(DEFAULT_SIZE.height, height) };
}
