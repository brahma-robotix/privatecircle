/// <reference types="vitest" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const NEWS_REFRESH_TTL_MS = 15 * 60 * 1000;
const NEWS_MANUAL_COOLDOWN_MS = 60 * 1000;

/**
 * Dev-only middleware serving a single generic, unauthenticated news catalog
 * at /circle-news.json. Ignores cookies, auth headers, and query params so user
 * identities and topic preferences are NEVER forwarded to upstream news feeds.
 */
function privateCircleLiveNewsPlugin(): Plugin {
  let cachedJson: string | null = null;
  let lastFetchedAt = 0;
  let inflight: Promise<string> | null = null;

  async function loadCatalog(forceCooldownBypass = false): Promise<string> {
    const now = Date.now();
    const minInterval = forceCooldownBypass ? NEWS_MANUAL_COOLDOWN_MS : NEWS_REFRESH_TTL_MS;
    if (cachedJson && now - lastFetchedAt < minInterval) {
      return cachedJson;
    }
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        // Dynamically import JS aggregator; keep public/circle-news.json as fallback on error.
        // @ts-expect-error scripts/fetch-news.mjs is plain ESM JavaScript
        const mod = await import('./scripts/fetch-news.mjs');
        const { articles } = await mod.fetchNewsCatalog();
        if (Array.isArray(articles) && articles.length > 0) {
          cachedJson = JSON.stringify(articles);
          lastFetchedAt = Date.now();
          return cachedJson;
        }
      } catch {
        // Fall through to bundled public/circle-news.json
      }
      if (cachedJson) return cachedJson;
      try {
        const fallback = await readFile(resolve(process.cwd(), 'public/circle-news.json'), 'utf8');
        cachedJson = fallback;
        lastFetchedAt = Date.now();
        return fallback;
      } catch {
        return '[]';
      }
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  return {
    name: 'privatecircle-live-news',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/circle-news.json', async (_req, res) => {
        // Deliberately ignore _req.headers, cookies, and query parameters for privacy.
        const body = await loadCatalog(false);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.end(body);
      });
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), privateCircleLiveNewsPlugin()],
  build: {
    cssMinify: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/@supabase')) {
            return 'vendor-supabase';
          }
          if (id.includes('node_modules/react') || id.includes('node_modules/react-dom')) {
            return 'vendor-react';
          }
        },
      },
    },
  },
  server: {
    host: true, // Exposes server to local network (Wi-Fi) so phones/tablets can connect
    allowedHosts: true, // Allows tunnels like Cloudflare/ngrok to connect without 403
  },
  test: {
    environment: 'jsdom',
    globals: true,
  },
});
