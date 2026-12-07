import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// Version shown on the login page, inlined through `define` below. Read with
// fs rather than `import pkg from '../package.json'`, because a JSON import
// would drag the entire manifest into the bundle to read one field.
//
// The ROOT manifest is the single source of truth: one image ships both the API
// and the frontend, so a single version describes the whole app and there is
// only one number to bump. The two workspace manifests are kept at the same
// number for consistency, but they are private and never published, so nothing
// reads their versions.
//
// Semver from here on: MAJOR for incompatible changes, MINOR for additive
// features, PATCH for fixes. A git SHA would be more informative still, but
// .git is excluded from the build context (.dockerignore), so it is not
// available to the image build.
const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8')
);

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      // NOTE: no `includeAssets` and no `includeManifestIcons`. Both glob
      // publicDir into workbox.additionalManifestEntries, and globPatterns below
      // independently globs the dist output -- which already contains every file
      // copied out of public/. Using them listed each public/ asset twice in the
      // precache manifest. globPatterns alone covers everything.
      includeManifestIcons: false,
      workbox: {
        // `webmanifest` is intentionally absent: manifest.webmanifest is added to
        // the precache by the `manifest` option below, so globbing for it too
        // listed it twice.
        globPatterns: ['**/*.{js,css,ico,png,svg}'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/assets\//],
        // NOTE: deliberately no runtimeCaching for /api. A NetworkFirst handler
        // here writes authenticated API responses into the service worker's
        // CacheStorage, which is same-origin readable and outlives logout --
        // that would persist guest-token secrets and other users' gift data in
        // a cache the app never clears. Only static app-shell assets are
        // precached; every /api request must go to the network.
      },
      manifest: {
        name: 'Unwrapp',
        short_name: 'Unwrapp',
        description: 'A secure gift-request PWA for events and individuals.',
        theme_color: '#1a1a2e',
        background_color: '#16213e',
        display: 'standalone',
        orientation: 'portrait',
        icons: [
          {
            src: 'icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
          },
        ],
      },
    }),
  ],
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:8585',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
