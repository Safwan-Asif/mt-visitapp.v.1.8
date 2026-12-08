import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { TextScaleOption } from './types';

type Theme = 'dark' | 'light';

interface ThemeContextType {
  theme: Theme;
  isDark: boolean;
  toggleTheme: () => void;
  setTheme: (theme: Theme) => void;
  textScale: TextScaleOption;
  setTextScale: (scale: TextScaleOption) => void;
  activeUser: string | null;
  setActiveUser: (username: string | null) => void;
}

const VALID_SCALES: TextScaleOption[] = [0.9, 1.0, 1.1, 1.2];
const USER_PREFS_PREFIX = 'mta_prefs_v2__';

export function normalizeTextScale(raw: unknown): TextScaleOption {
  const num = Number(raw);
  const found = VALID_SCALES.find((s) => Math.abs(s - num) < 0.01);
  return found ?? 1.0;
}

export function getUserPrefsStorageKey(username?: string | null): string | null {
  const clean = String(username || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '_');
  return clean ? `${USER_PREFS_PREFIX}${clean}` : null;
}

export function readStoredUserPrefs(username?: string | null): {
  theme: Theme;
  textScale: TextScaleOption;
} {
  try {
    const key = getUserPrefsStorageKey(username);
    if (key) {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        const theme: Theme = parsed?.theme === 'light' ? 'light' : 'dark';
        const textScale = normalizeTextScale(parsed?.textScale);
        return { theme, textScale };
      }
      // New user profile starts cleanly at defaults instead of leaking another user's prefs
      return { theme: 'dark', textScale: 1.0 };
    }

    const legacyTheme = localStorage.getItem('mta_theme') || localStorage.getItem('shelf_audit_theme');
    const legacyScale = localStorage.getItem('mta_text_scale');
    return {
      theme: legacyTheme === 'light' ? 'light' : 'dark',
      textScale: normalizeTextScale(legacyScale)
    };
  } catch {
    return { theme: 'dark', textScale: 1.0 };
  }
}

export function writeStoredUserPrefs(
  username: string | null | undefined,
  prefs: { theme: Theme; textScale: TextScaleOption }
): void {
  try {
    const key = getUserPrefsStorageKey(username);
    if (key) {
      localStorage.setItem(key, JSON.stringify(prefs));
    } else {
      localStorage.setItem('mta_theme', prefs.theme);
      localStorage.setItem('mta_text_scale', String(prefs.textScale));
    }
  } catch {
    // ignore storage quota errors
  }
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [activeUser, setActiveUserState] = useState<string | null>(null);
  const activeUserRef = React.useRef<string | null>(null);
  const [theme, setThemeState] = useState<Theme>(() => readStoredUserPrefs(null).theme);
  const [textScale, setTextScaleState] = useState<TextScaleOption>(
    () => readStoredUserPrefs(null).textScale
  );

  const setActiveUser = useCallback((username: string | null) => {
    const normalized = username ? username.trim().toLowerCase() : null;
    if (activeUserRef.current === normalized) return;
    activeUserRef.current = normalized;
    const loaded = readStoredUserPrefs(normalized);
    setActiveUserState(normalized);
    setThemeState(loaded.theme);
    setTextScaleState(loaded.textScale);
  }, []);

  useEffect(() => {
    try {
      if (theme === 'dark') {
        document.documentElement.classList.add('dark');
      } else {
        document.documentElement.classList.remove('dark');
      }
      writeStoredUserPrefs(activeUser, { theme, textScale });
    } catch {
      // ignore
    }
  }, [theme, textScale, activeUser]);

  useEffect(() => {
    try {
      document.documentElement.style.setProperty('--marviz-text-scale', String(textScale));
      document.documentElement.style.fontSize = `${Math.round(16 * textScale * 100) / 100}px`;
      document.documentElement.setAttribute('data-text-scale', String(textScale));
    } catch {
      // ignore
    }
  }, [textScale]);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const setTheme = useCallback((newTheme: Theme) => {
    setThemeState(newTheme);
  }, []);

  const setTextScale = useCallback((scale: TextScaleOption) => {
    setTextScaleState(normalizeTextScale(scale));
  }, []);

  return (
    <ThemeContext.Provider
      value={{
        theme,
        isDark: theme === 'dark',
        toggleTheme,
        setTheme,
        textScale,
        setTextScale,
        activeUser,
        setActiveUser
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
};

const defaultThemeContext: ThemeContextType = {
  theme: 'dark',
  isDark: true,
  toggleTheme: () => {},
  setTheme: () => {},
  textScale: 1.0,
  setTextScale: () => {},
  activeUser: null,
  setActiveUser: () => {}
};

export const useTheme = () => {
  const context = useContext(ThemeContext);
  return context || defaultThemeContext;
};
