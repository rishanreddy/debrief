import { useCallback, useState } from 'react';

export type ThemeChoice = 'system' | 'light' | 'dark';
// Browser storage keys keep their names from before the rename, so saved choices carry over.
const KEY = 'robodiag.theme';

function read(): ThemeChoice {
  try {
    const saved = localStorage.getItem(KEY);
    return saved === 'light' || saved === 'dark' ? saved : 'system';
  } catch { return 'system'; }
}

/** Light or dark follows this computer unless the person chooses. The choice stays in this browser. */
export function useTheme() {
  const [theme, setTheme] = useState<ThemeChoice>(read);
  const choose = useCallback((next: ThemeChoice) => {
    setTheme(next);
    if (next === 'system') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = next;
    try { if (next === 'system') localStorage.removeItem(KEY); else localStorage.setItem(KEY, next); } catch { /* The choice still applies for this visit. */ }
  }, []);
  return { theme, choose };
}
