import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({ command }) => {
  const isBuild = command === 'build';
  return {
    plugins: [
      react(),
      tailwindcss(),
      ...(isBuild
        ? [
            VitePWA({
              registerType: 'autoUpdate',
              includeAssets: ['favicon.ico', 'apple-touch-icon.png', 'icon.svg'],
              manifest: {
                id: '/',
                name: 'Profit Bull — NSE Smart Intraday Scanner',
                short_name: 'Profit Bull',
                description: 'Real-time NSE intraday stock & F&O scanner, breakout alert terminal, daily performance tracker, and Angel One SmartAPI automation.',
                theme_color: '#060b16',
                background_color: '#060b16',
                display: 'standalone',
                orientation: 'portrait',
                start_url: '/',
                scope: '/',
                lang: 'en-IN',
                categories: ['finance', 'business', 'utilities'],
                icons: [
                  {
                    src: '/pwa-192x192.png',
                    sizes: '192x192',
                    type: 'image/png',
                    purpose: 'any',
                  },
                  {
                    src: '/pwa-512x512.png',
                    sizes: '512x512',
                    type: 'image/png',
                    purpose: 'any',
                  },
                  {
                    src: '/pwa-maskable-512x512.png',
                    sizes: '512x512',
                    type: 'image/png',
                    purpose: 'maskable',
                  },
                ],
                shortcuts: [
                  {
                    name: 'Live Scanner',
                    short_name: 'Scanner',
                    url: '/?tab=dashboard',
                    icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
                  },
                  {
                    name: 'Performance',
                    short_name: 'Performance',
                    url: '/?tab=performance',
                    icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
                  },
                ],
              },
              workbox: {
                skipWaiting: true,
                clientsClaim: true,
                cleanupOutdatedCaches: true,
                maximumFileSizeToCacheInBytes: 10 * 1024 * 1024,
                globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
                navigateFallbackDenylist: [
                  /^\/api\//,
                  /^\/downloads\//,
                  /^\/\.well-known\//,
                  /^\/privacy-policy/,
                  /^\/account-deletion/,
                ],
                runtimeCaching: [
                  {
                    urlPattern: ({ url }) =>
                      url.pathname.startsWith('/api/') ||
                      url.pathname.startsWith('/downloads/') ||
                      url.pathname.startsWith('/.well-known/') ||
                      url.pathname.startsWith('/privacy-policy') ||
                      url.pathname.startsWith('/account-deletion'),
                    handler: 'NetworkOnly',
                  },
                  {
                    urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
                    handler: 'CacheFirst',
                    options: {
                      cacheName: 'google-fonts-cache',
                      expiration: {
                        maxEntries: 10,
                        maxAgeSeconds: 60 * 60 * 24 * 365,
                      },
                      cacheableResponse: {
                        statuses: [0, 200],
                      },
                    },
                  },
                  {
                    urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
                    handler: 'CacheFirst',
                    options: {
                      cacheName: 'gstatic-fonts-cache',
                      expiration: {
                        maxEntries: 10,
                        maxAgeSeconds: 60 * 60 * 24 * 365,
                      },
                      cacheableResponse: {
                        statuses: [0, 200],
                      },
                    },
                  },
                ],
              },
              devOptions: {
                enabled: false,
                type: 'module',
              },
            }),
          ]
        : []),
    ],
    resolve: {
      alias: {
        '@': path.resolve(fileURLToPath(new URL('.', import.meta.url))),
      },
    },
    build: {
      target: 'es2020',
      cssCodeSplit: true,
      chunkSizeWarningLimit: 600,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules')) {
              if (id.includes('lucide-react')) return 'icons-vendor';
              if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('scheduler')) {
                return 'react-vendor';
              }
            }
          },
        },
      },
    },
    server: {
      hmr: false as const,
      ws: false as const,
    },
  };
});
