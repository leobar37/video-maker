import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * Browser-less UI/component tests (test:ui): happy-dom + @testing-library,
 * with mocked API transports. Deliberately SEPARATE from vitest.config.ts
 * (which runs inside the emulated workerd via @cloudflare/vitest-plugin —
 * React/DOM cannot run there, and vice versa).
 */
export default defineConfig({
  test: {
    environment: 'happy-dom',
    include: ['tests/**/*.test.tsx'],
    globals: false,
    setupFiles: ['tests/ui-setup.ts'],
  },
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
    // Keep package entry resolution browser-ish for UI tests.
    mainFields: ['module', 'main'],
  },
});
