/**
 * Applies the saved colour scheme before the React bundle loads, so the first
 * paint is already correct and there is no flash of the wrong theme.
 *
 * This file is intentionally a plain classic script (not a module) so it can
 * be referenced with <script src="/theme-init.js"> from index.html. The app's
 * Content-Security-Policy sets `script-src 'self'`, which permits same-origin
 * script files but forbids inline <script> blocks, so the bootstrap has to live
 * in a file rather than be injected into the HTML.
 *
 * It writes only the `data-theme` attribute (consumed by styles.css) and the
 * `theme-color` meta tag, and swallows every error: if localStorage or
 * matchMedia is unavailable (private browsing, disabled storage) the document
 * simply keeps the dark default defined in `:root`.
 */
(function () {
  try {
    var stored = localStorage.getItem('giftlist.theme');
    var theme =
      stored === 'light' || stored === 'dark'
        ? stored
        : window.matchMedia &&
          window.matchMedia('(prefers-color-scheme: light)').matches
          ? 'light'
          : 'dark';

    document.documentElement.setAttribute('data-theme', theme);

    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'light' ? '#ffffff' : '#1a1a2e');
    }
  } catch (e) {
    /* No theme applied; the :root dark defaults still render correctly. */
  }
})();