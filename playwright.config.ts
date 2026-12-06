import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './browser-test',
  timeout: 60_000,
  use: { baseURL: 'http://127.0.0.1:4173' },
  webServer: {
    command: 'npm exec -- vite playground --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
  },
});
