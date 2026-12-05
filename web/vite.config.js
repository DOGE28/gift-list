import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['**/*.{js,css,ico,png,svg,webmanifest}'],
      workbox: {
        globPatterns: ['**/*.{js,css,ico,png,svg,webmanifest}'],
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
        name: 'Gift List',
        short_name: 'GiftList',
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
