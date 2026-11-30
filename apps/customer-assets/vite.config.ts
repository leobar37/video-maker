import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import { cloudflare } from '@cloudflare/vite-plugin';
import react from '@vitejs/plugin-react';

// Minimal TanStack Start app bundleable for Cloudflare Workers
// (developers.cloudflare.com/workers/framework-guides/web-apps/tanstack-start).
// P-001 is emulation-only: no deploy, no wrangler login.
export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@videomaker\/customer-assets$/,
        replacement: fileURLToPath(
          new URL('../../packages/customer-assets/src/contracts.ts', import.meta.url),
        ),
      },
      {
        find: /^@videomaker\/customer-assets\/client$/,
        replacement: fileURLToPath(
          new URL('../../packages/customer-assets/src/client.ts', import.meta.url),
        ),
      },
      {
        find: /^@videomaker\/customer-assets\/calendar$/,
        replacement: fileURLToPath(
          new URL('../../packages/customer-assets/src/calendar-contracts.ts', import.meta.url),
        ),
      },
    ],
  },
  plugins: [cloudflare({ viteEnvironment: { name: 'ssr' } }), tanstackStart(), react()],
});
