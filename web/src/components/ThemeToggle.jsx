import React from 'react';
import { useTheme } from '../context/ThemeContext.jsx';

/**
 * Header control that switches between the light and dark colour schemes.
 *
 * The icons are inline SVG rather than emoji or a webfont: the app's CSP sets
 * `style-src 'self'`, which blocks any `style="..."` attribute, so these SVGs
 * use only presentation attributes (`fill`, `stroke`) and all sizing comes from
 * styles.css. `aria-hidden` keeps the icon out of the accessible name; the
 * visible label is supplied by a visually-hidden span.
 *
 * No <mask>/<defs> and no generated element ids are used, so the markup cannot
 * collide if the toggle is ever rendered more than once.
 */
export default function ThemeToggle() {
  const { theme, toggleTheme } = useTheme();
  const isDark = theme === 'dark';
  const label = isDark ? 'Switch to light theme' : 'Switch to dark theme';

  return (
    <button
      type="button"
      className="theme-toggle"
      onClick={toggleTheme}
      aria-pressed={isDark}
      title={label}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        {isDark ? (
          /* Crescent: a large outer arc closed by a smaller inner arc. */
          <path
            d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"
            fill="currentColor"
          />
        ) : (
          /* Sun: filled core plus eight evenly spaced rays. */
          <>
            <circle cx="12" cy="12" r="4" fill="currentColor" />
            <path
              d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              fill="none"
            />
          </>
        )}
      </svg>
      <span className="visually-hidden">{label}</span>
    </button>
  );
}