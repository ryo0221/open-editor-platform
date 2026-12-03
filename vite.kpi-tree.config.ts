import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'tests/fixtures/kpi-tree',
  cacheDir: fileURLToPath(new URL('./node_modules/.vite/kpi-tree', import.meta.url)),
  publicDir: false,
  plugins: [react()],
  server: { host: '127.0.0.1', port: 5193, strictPort: true },
  preview: { host: '127.0.0.1', port: 4193, strictPort: true },
  build: { outDir: '../../../dist/kpi-tree', emptyOutDir: true },
});
