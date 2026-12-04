import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * The system flow book (docs/SYSTEM-FLOWS.html, built by tools/flow-guide) served at /guides/system-flows.html, so every
 * staff role can open it from the app's menu (owner order 4 Dec 2026). Copied at build time; one source file in git.
 */
const FLOWS_URL = '/guides/system-flows.html';
const flowsFile = fileURLToPath(new URL('../../docs/SYSTEM-FLOWS.html', import.meta.url));
function systemFlows(): Plugin {
  return {
    name: 'bestie-system-flows',
    configureServer(server) {
      server.middlewares.use(FLOWS_URL, (_req, res) => {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(readFileSync(flowsFile));
      });
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: FLOWS_URL.slice(1),
        source: readFileSync(flowsFile),
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), systemFlows()],
  // Absolute asset paths: nested routes such as /sso/callback must never resolve assets relatively
  // (docs/SSO-Aivora-Supabase.md, step 1).
  base: '/',
  // One shared .env.local at the repo root (see docs/ENVIRONMENT.md).
  envDir: '../..',
  server: { port: 5173 },
  test: {
    environment: 'jsdom',
    css: false,
    setupFiles: ['./src/test-setup.ts'],
    exclude: ['e2e/**', 'node_modules/**', 'dist/**'],
  },
});
