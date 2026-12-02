// Browser checks of the built game site (npm run test:e2e). The site is built without a database (browser-only play), so the checks need no
// secrets and never touch real data, and served from its own folder so the normal build output is left alone.
import { defineConfig } from '@playwright/test';

const PORT = 4180;
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  retries: process.env['CI'] ? 1 : 0,
  reporter: process.env['CI'] ? 'github' : 'list',
  use: { baseURL: `http://localhost:${PORT}`, browserName: 'chromium' },
  webServer: {
    command: `npx vite build --outDir dist-e2e --emptyOutDir && npx vite preview --outDir dist-e2e --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    timeout: 180_000,
    reuseExistingServer: !process.env['CI'],
    // An empty variable wins over the developer's .env: the checks always run without a database.
    env: { VITE_SUPABASE_URL: '', VITE_SUPABASE_ANON_KEY: '', VITE_STEAM_LOGIN: '' },
  },
});
