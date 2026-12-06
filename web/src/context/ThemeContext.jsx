import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';

/**
 * Colour-scheme state for the app.
 *
 * `public/theme-init.js` has already run by the time this provider mounts and
 * has written the resolved scheme onto <html data-theme="...">. That attribute
 * is therefore the single source of truth for the *initial* value here — we
 * read it rather than re-deriving it, so the two files can never disagree about
 * what the user is currently seeing.
 *
 * Only explicit user choices are persisted. While nothing is stored, the system
 * `prefers-color-scheme` still wins, so a user who never touches the toggle
 * keeps following their OS.
 */

const STORAGE_KEY = 'giftlist.theme';
const META_COLOR_LIGHT = '#ffffff';
const META_COLOR_DARK = '#1a1a2e';

/** localStorage can throw in private browsing / when storage is blocked. */
function readStored() {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null;
  }
}

function writeStored(theme) {
  try {
    window.localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    /* Storage unavailable; the theme still applies for this page view. */
  }
}

function systemPrefersLight() {
  return Boolean(
    window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches,
  );
}

/** The scheme theme-init.js left on <html>, falling back to the system one. */
function resolveInitialTheme() {
  const attr = document.documentElement.getAttribute('data-theme');
  if (attr === 'light' || attr === 'dark') return attr;
  return readStored() || (systemPrefersLight() ? 'light' : 'dark');
}

/** Applies the scheme to the document; safe to call repeatedly. */
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', theme === 'light' ? META_COLOR_LIGHT : META_COLOR_DARK);
  }
}

const ThemeContext = createContext(null);

export function ThemeProvider({ children }) {
  const [theme, setThemeState] = useState(resolveInitialTheme);

  // Keep the DOM in step with state. The initial run is idempotent with
  // theme-init.js, so re-applying the same value costs nothing.
  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  // Follow the OS while the user has not made an explicit choice.
  useEffect(() => {
    if (readStored()) return undefined;
    if (!window.matchMedia) return undefined;

    const media = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = (e) => {
      // Re-read storage: the user may have clicked the toggle after this
      // effect ran, and an explicit choice must win over the OS from then on.
      if (readStored()) return;
      setThemeState(e.matches ? 'light' : 'dark');
    };

    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  const setTheme = useCallback((next) => {
    if (next !== 'light' && next !== 'dark') return;
    writeStored(next);
    setThemeState(next);
  }, []);

  const toggleTheme = useCallback(() => {
    // Computed outside the updater: state updaters must stay pure, and
    // StrictMode invokes them twice in development.
    const next = theme === 'light' ? 'dark' : 'light';
    writeStored(next);
    setThemeState(next);
  }, [theme]);

  return (
    <ThemeContext.Provider value={{ theme, setTheme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
  return ctx;
}

export default ThemeContext;