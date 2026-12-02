import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/fixtures/kpi-tree',
  testMatch: 'editor.spec.ts',
  use: { baseURL: 'http://127.0.0.1:5193', browserName: 'chromium' },
  webServer: {
    command: 'npm exec -- vite --config vite.kpi-tree.config.ts',
    url: 'http://127.0.0.1:5193',
  },
});
