import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  root: 'apps/react-ui-reference',
  plugins: [react()],
  resolve: {
    alias: {
      '@reference/ui': fileURLToPath(
        new URL('./apps/react-ui-reference/src/components.tsx', import.meta.url),
      ),
      '@reference/product-image': fileURLToPath(
        new URL('./tests/fixtures/office/images/quadrants.png', import.meta.url),
      ),
      '@reference/dependency-style': fileURLToPath(
        new URL('./apps/react-ui-reference/public/styles/dependency-fixture.css', import.meta.url),
      ),
    },
  },
  // This machine only; expose on the LAN with --host 0.0.0.0 when asked.
  server: { host: '127.0.0.1', port: 5174, strictPort: true },
  preview: { host: '127.0.0.1', port: 4174, strictPort: true },
  build: {
    rollupOptions: {
      treeshake: false,
      input: ['index.html', 'design.html'].map((entry) =>
        fileURLToPath(new URL(`./apps/react-ui-reference/${entry}`, import.meta.url)),
      ),
    },
    outDir: '../../dist/react-ui-preview',
    emptyOutDir: true,
  },
});
