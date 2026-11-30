import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';

// Dashboard local del operador (trusted-tailnet): TanStack Start sobre
// Bun/Node con acceso al filesystem del repo. Sin Cloudflare, sin deploy.
const srcDir = path.resolve(import.meta.dirname, './src');
const clientOnlyStub = path.resolve(import.meta.dirname, './src/server/app.client-stub.ts');
const heavyStub = path.resolve(import.meta.dirname, './src/server/heavy-stub.cjs');

/**
 * En el entorno client, los módulos solo-Node (orquestación creator y las
 * toolchain pesadas que arrastra cli → remotion bundler) se sustituyen por
 * stubs inertes. El SSR los externaliza y los resuelve el runtime.
 */
function clientHeavyStubs(): Plugin {
  return {
    name: 'dashboard-client-heavy-stubs',
    enforce: 'pre',
    applyToEnvironment: (environment) => environment.name === 'client',
    resolveId(source) {
      if (source === '@/server/app' || /server\/app(\.server)?\.ts$/.test(source)) return clientOnlyStub;
      if (source === '@videomaker/cli') return clientOnlyStub;
      if (source !== '@remotion/player' && /^@remotion\//.test(source)) return heavyStub;
      if (/^@rspack\//.test(source)) return heavyStub;
      if (source === 'lightningcss' || source === 'terser-webpack-plugin' || source === 'playwright-core') return heavyStub;
      return null;
    },
  };
}

export default defineConfig({
  resolve: { alias: { '@': srcDir } },
  environments: {
    ssr: {
      build: {
        rollupOptions: {
          external: [
            /^@videomaker\//, /^@remotion\/(?!player)/, /^@rspack\//,
            'remotion', 'playwright-core', 'lightningcss', 'terser-webpack-plugin',
          ],
        },
      },
    },
  },
  build: {
    rollupOptions: {
      external: [
        // Browser-safe Player/core must be bundled, not emitted as unresolved bare imports.
        /^@videomaker\//, /^@remotion\/(?!player)/, /^@rspack\//,
        'playwright-core', 'lightningcss', 'terser-webpack-plugin',
      ],
    },
  },
  server: { host: '0.0.0.0', port: 8150, strictPort: true },
  plugins: [clientHeavyStubs(), tanstackStart(), react()],
});
