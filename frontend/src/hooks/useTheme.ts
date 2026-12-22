import { useCallback, useEffect, useState } from 'react';

export type ThemeChoice = 'system' | 'light' | 'dark';

declare global {
  interface Window {
    /** Present only in the desktop app (desktop/src/preload.ts). */
    debriefDesktop?: { setTheme: (theme: ThemeChoice) => void };
  }
}
// Browser storage keys keep their names from before the rename, so saved choices carry over.
const KEY = 'robodiag.theme';
const DARK_QUERY = '(prefers-color-scheme: dark)';

function read(): ThemeChoice {
  try {
    const saved = localStorage.getItem(KEY);
    return saved === 'light' || saved === 'dark' ? saved : 'system';
  } catch { return 'system'; }
}

function computerIsDark(): boolean {
  try { return window.matchMedia(DARK_QUERY).matches; } catch { return false; }
}

/**
 * Light or dark follows this computer until the person flips the switch. The choice stays in this
 * browser. `dark` is what is on screen now, whichever way it was decided.
 */
export function useTheme() {
  const [theme, setTheme] = useState<ThemeChoice>(read);
  const [computer, setComputer] = useState(computerIsDark);
  useEffect(() => {
    let query: MediaQueryList;
    try { query = window.matchMedia(DARK_QUERY); } catch { return; }
    const update = () => setComputer(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const choose = useCallback((next: ThemeChoice) => {
    setTheme(next);
    if (next === 'system') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = next;
    window.debriefDesktop?.setTheme(next);
    try { if (next === 'system') localStorage.removeItem(KEY); else localStorage.setItem(KEY, next); } catch { /* The choice still applies for this visit. */ }
  }, []);
  return { theme, choose, dark: theme === 'dark' || (theme === 'system' && computer) };
}
