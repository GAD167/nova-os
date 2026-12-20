import dns from 'node:dns';
import { defineConfig } from 'vitest/config';
import { VitePWA } from 'vite-plugin-pwa';

// Prefer IPv4 so Node's HTTP proxy doesn't stall on broken/slow IPv6 routes
dns.setDefaultResultOrder('ipv4first');

export default defineConfig({
  server: {
    port: 5173,
    host: true,
    proxy: {
      '/api/freeai': {
        target: 'https://www.freeai.com/api',
        changeOrigin: true,
        timeout: 30000,
        proxyTimeout: 30000,
        headers: {
          'Accept-Encoding': 'identity',
        },
        rewrite: (path) => path.replace(/^\/api\/freeai/, ''),
        configure: (proxy) => {
          proxy.on('proxyRes', (proxyRes) => {
            const contentType = String(proxyRes.headers['content-type'] ?? '');
            if (contentType.includes('text/event-stream')) {
              proxyRes.headers['cache-control'] = 'no-cache, no-transform';
              proxyRes.headers['x-accel-buffering'] = 'no';
              delete proxyRes.headers['content-encoding'];
            }
          });
        },
      },
      '/api/nvidia': {
        target: 'https://integrate.api.nvidia.com',
        changeOrigin: true,
        timeout: 30000,
        proxyTimeout: 30000,
        headers: {
          'Accept-Encoding': 'identity',
        },
        rewrite: (path) => path.replace(/^\/api\/nvidia/, ''),
      },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      manifestFilename: 'manifest.json',
      includeAssets: ['icons/nova-icon.svg', 'icons/nova-192.png', 'icons/nova-512.png'],
      manifest: {
        name: 'NOVA OS',
        short_name: 'NOVA',
        description: 'AETHER-FLUX voice, vision, 3D hologram, and coding AI shell',
        theme_color: '#03060c',
        background_color: '#03060c',
        display: 'standalone',
        orientation: 'any',
        start_url: '/',
        scope: '/',
        icons: [
          {
            src: 'icons/nova-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any maskable',
          },
          {
            src: 'icons/nova-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
          {
            src: 'icons/nova-icon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/storage\.googleapis\.com\/mediapipe-models\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'mediapipe-models',
              expiration: { maxEntries: 6, maxAgeSeconds: 60 * 60 * 24 * 30 },
            },
          },
        ],
      },
    }),
  ],
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
