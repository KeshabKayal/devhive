import { useEffect, useState } from 'react';

export type ThemePref = 'system' | 'light' | 'dark';
const KEY = 'devhive.theme';

function read(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

/** System by default; an explicit choice is stored and applied via data-theme (see public/theme.js). */
export function useTheme(): [ThemePref, (next: ThemePref) => void] {
  const [pref, setPref] = useState<ThemePref>(read);
  useEffect(() => {
    const root = document.documentElement;
    try {
      if (pref === 'system') {
        delete root.dataset.theme;
        localStorage.removeItem(KEY);
      } else {
        root.dataset.theme = pref;
        localStorage.setItem(KEY, pref);
      }
    } catch {
      /* storage unavailable: the choice lasts for this page only */
    }
  }, [pref]);
  return [pref, setPref];
}
