import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Pruebas de UI (componentes + hooks de features) con Happy DOM.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'happy-dom',
    include: ['src/**/*.test.tsx', 'src/**/*.test.ts'],
  },
});
