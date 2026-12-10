import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';

/** Link previews (og:image and friends) need the site's full address. Vercel's build sets VERCEL_PROJECT_PRODUCTION_URL to the
 *  production domain, so the address never has to be written into the repository. A build without it (local builds, tests)
 *  drops the tags that would otherwise hold the placeholder. */
export function siteOrigin(host: string | undefined = process.env['VERCEL_PROJECT_PRODUCTION_URL']): Plugin {
  return {
    name: 'site-origin',
    transformIndexHtml(html: string): string {
      const clean = (host ?? '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
      if (/^[a-z0-9.-]+(:\d+)?$/i.test(clean)) return html.split('__SITE_ORIGIN__').join(`https://${clean}`);
      return html.replace(/\n[ \t]*<meta [^>]*__SITE_ORIGIN__[^>]*>/g, '');
    },
  };
}

// Root base: pages have real addresses (/case/starter), so the site's files are found from the site root, not from the page's folder.
export default defineConfig({
  base: '/',
  plugins: [siteOrigin()],
  build: {
    target: 'es2022',
    // Build files (scripts, styles, fonts) carry a fingerprint in their name and go to a folder of their own, away from public/assets (pictures
    // with fixed names). vercel.json caches exactly this folder for a year; tests/security-headers.test.ts keeps the two in step.
    assetsDir: 'immutable',
    sourcemap: false,                                                    // nothing for visitors in them; the repository is the readable source
    chunkSizeWarningLimit: 600,
  },
  server: { port: 5173, strictPort: true },
  preview: { port: 4173 },
  test: {
    environment: 'happy-dom',
    include: ['tests/**/*.test.ts'],
    // Tests always run without a backend, whatever is in the developer's local .env.
    env: { VITE_SUPABASE_URL: '', VITE_SUPABASE_ANON_KEY: '', VITE_STEAM_LOGIN: '' },
  },
});
