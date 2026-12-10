// @vitest-environment node
// The game site's security headers (vercel.json) and the rule that makes a strict script policy possible: no inline event handlers in the page code.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = new URL('../', import.meta.url);
const cfg = JSON.parse(readFileSync(new URL('vercel.json', root), 'utf8')) as { buildCommand: string; outputDirectory: string; headers: { source: string; headers: { key: string; value: string }[] }[] };
const h = new Map(cfg.headers[0]!.headers.map(x => [x.key.toLowerCase(), x.value]));
const csp = Object.fromEntries((h.get('content-security-policy') ?? '').split(';').map(d => d.trim()).filter(Boolean).map(d => { const [k, ...v] = d.split(/\s+/); return [k, v]; })) as Record<string, string[]>;

describe('vercel.json (the game site)', () => {
  it('still builds the game and sends headers for every path', () => {
    expect(cfg.buildCommand).toBe('npm run build'); expect(cfg.outputDirectory).toBe('dist');
    expect(cfg.headers[0]!.source).toBe('/(.*)');
  });
  it('forbids framing, sniffing and needless browser features', () => {
    expect(h.get('x-frame-options')).toBe('DENY');
    expect(h.get('x-content-type-options')).toBe('nosniff');
    expect(h.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(h.get('permissions-policy')).toMatch(/camera=\(\)/);
    expect(h.get('permissions-policy')).toMatch(/browsing-topics=\(\)/);
    expect(csp['frame-ancestors']).toEqual(["'none'"]);
  });
  it('runs only its own scripts, and talks only to itself and the database (https and realtime)', () => {
    expect(csp['script-src']).toEqual(["'self'"]);
    expect(csp['object-src']).toEqual(["'none'"]);
    expect(csp['connect-src']).toEqual(["'self'", 'https://*.supabase.co', 'wss://*.supabase.co']);
    expect(csp['font-src']).toEqual(["'self'"]);                                    // fonts are bundled: no third-party font host
    expect(csp['style-src']).not.toContain('https://fonts.googleapis.com');
    expect(csp['img-src']).not.toContain('https:');                                   // pictures only from the hosts that serve items and profile pictures
    expect(csp['img-src']).toEqual(expect.arrayContaining(['https://*.steamstatic.com', 'https://raw.githubusercontent.com', 'https://*.googleusercontent.com']));
    for (const [k, v] of Object.entries(csp)) expect(v.join(' '), k).not.toMatch(/unsafe-eval|http:/);
  });
});

// Build files get a fingerprint in their name (index-AbC123.js), so a changed file has a new address and the old one can be kept by browsers
// for a year. Only those: the pictures under /assets/cases and /assets/home, the catalogue files and the brand files keep their names when
// their content changes, so a long cache would show old pictures and prices. The build therefore writes its files to a folder of their own.
describe('the long cache for fingerprinted build files', () => {
  const vite = readFileSync(new URL('vite.config.ts', root), 'utf8');
  const dir = /assetsDir:\s*'([^']+)'/.exec(vite)?.[1] ?? '';
  const cacheRules = cfg.headers.filter(r => r.headers.some(x => x.key.toLowerCase() === 'cache-control'));
  const matches = (source: string, path: string): boolean => new RegExp(`^${source}$`).test(path);

  it('the build writes them to their own folder, which holds nothing with a fixed name', () => {
    expect(dir).toMatch(/^[a-z]+$/);
    expect(dir).not.toBe('assets');                                                  // public/assets holds the fixed-name pictures
    expect(existsSync(new URL(`public/${dir}`, root))).toBe(false);                 // nothing is copied into it as it is
    expect(readFileSync(new URL('src/error-report.ts', root), 'utf8')).toContain(`BUILD_DIR = '${dir}'`);       // error reports recognise our scripts by this folder
  });
  it('exactly that folder is cached for a year as immutable', () => {
    expect(cacheRules).toHaveLength(1);
    const rule = cacheRules[0]!;
    expect(rule.source).toBe(`/${dir}/(.*)`);
    expect(rule.headers).toEqual([{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }]);
    for (const p of [`/${dir}/index-AbC123.js`, `/${dir}/index-CTU34QEo.css`, `/${dir}/inter-latin-wght-normal-Dx4kXJAl.woff2`]) expect(matches(rule.source, p), p).toBe(true);
  });
  it('pages and files with a fixed name are left to the host\'s default (checked again on every visit)', () => {
    const rule = cacheRules[0]!;
    for (const p of ['/', '/crash', '/case/starter', '/index.html', '/assets/cases/starter.webp', '/assets/home/hero.webp', '/catalogue/items-1.json', '/brand/wordmark-dark.svg',
      '/favicon.svg', '/site.webmanifest', `/${dir}`, `/x/${dir}/index-AbC123.js`]) expect(matches(rule.source, p), p).toBe(false);
  });
  it('the security headers still reach the build files (the rule for every path stays first)', () => {
    expect(cfg.headers[0]!.source).toBe('/(.*)');
    expect(matches(cfg.headers[0]!.source, `/${dir}/index-AbC123.js`)).toBe(true);
  });
  it('the game build ships no source maps', () => {
    expect(vite).toMatch(/sourcemap:\s*false/);
  });
});

describe('the page code', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap(f => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : []; });
  it('has no inline event handlers (they would need unsafe-inline scripts)', () => {
    const src = new URL('src/', root).pathname.replace(/^\/([A-Za-z]:)/, '$1');
    for (const f of files(src)) {
      const text = readFileSync(f, 'utf8');
      expect(text, f).not.toMatch(/\son(error|load|click|input|change|submit|mouse\w*|key\w*)\s*=\s*["']/);
    }
  });
  it('index.html loads only module scripts from the site itself', () => {
    const html = readFileSync(new URL('index.html', root), 'utf8');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc="\/)/);
  });
});
