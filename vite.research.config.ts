import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'tests/fixtures/research',
  cacheDir: fileURLToPath(new URL('./node_modules/.vite/research', import.meta.url)),
  publicDir: false,
  plugins: [react()],
  server: { host: '127.0.0.1', port: 5194, strictPort: true },
  preview: { host: '127.0.0.1', port: 4194, strictPort: true },
  build: { outDir: '../../../dist/research', emptyOutDir: true },
});
