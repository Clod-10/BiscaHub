import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(() => {
  return {
    define: {
      __BISCAHUB_VERSION__: JSON.stringify(process.env.VITE_APP_VERSION || '0.0.0'),
    },
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        injectRegister: false,
        includeAssets: ['favicon.ico', 'favicon.png', 'apple-touch-icon.png'],
        manifest: {
          id: '/',
          name: 'BiscaHub',
          short_name: 'BiscaHub',
          description: 'Benvenuto nel primo spazio virtuale al mondo per attonnare serpienti',
          lang: 'it',
          theme_color: '#0f0b08',
          background_color: '#0f0b08',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          launch_handler: {
            client_mode: ['focus-existing', 'auto'],
          },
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
        },
        workbox: {
          cleanupOutdatedCaches: true,
          clientsClaim: true,
          skipWaiting: true,
          navigateFallbackDenylist: [/^\/\.well-known\//],
          maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
          dontCacheBustURLsMatching: /^assets\/[^/]+-[A-Za-z0-9_-]{8}\./,
          globPatterns: ['**/*.{js,css,html,ico,png,webp,svg,woff2}'],
          globIgnores: [
            'pwa-*.png',
            'favicon.ico',
            'favicon.png',
            'apple-touch-icon.png',
            'src/assets/images/00_icona_app_biscahub.webp',
            'src/assets/images/up_is_down_map_real.webp',
          ],
          runtimeCaching: [
            {
              urlPattern: /\/(?:src\/assets\/images|assets\/suits|assets\/pokemon)\//i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'biscahub-artwork-cache',
                expiration: {
                  maxEntries: 120,
                  maxAgeSeconds: 60 * 60 * 24 * 90,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /\/assets\/audio\//i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'biscahub-audio-cache',
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 60 * 24 * 90,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
