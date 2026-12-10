// What keeps the page from jumping while it loads (measured in a browser, see docs/TESTING-GUIDE.md; these are the rules behind the numbers):
// the page area fills the screen before its page is drawn, pictures tell the browser their shape before the file arrives, the two start-up
// fonts are fetched at once, and the footer is drawn after the first page.
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { avatar, caseArt } from '../src/ui.js';
import { state } from '../src/state.js';

const root = process.cwd();
const read = (p: string): string => readFileSync(resolve(root, p), 'utf8');
/** Width and height of a WebP file, from its header. */
function webpSize(file: string): [number, number] {
  const b = readFileSync(file), kind = b.toString('ascii', 12, 16);
  if (kind === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
  if (kind === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  const v = b.readUInt32LE(21); return [1 + (v & 0x3fff), 1 + ((v >> 14) & 0x3fff)];
}

describe('pictures keep their place before they arrive', () => {
  it('a case picture says it is square, and every case picture in the site really is 640 x 640', () => {
    const html = caseArt({ img: '/assets/cases/starter.webp' });
    expect(html).toContain('width="640"'); expect(html).toContain('height="640"'); expect(html).toContain('loading="lazy"');
    const dir = resolve(root, 'public/assets/cases');
    for (const f of readdirSync(dir).filter(n => n.endsWith('.webp'))) expect(webpSize(resolve(dir, f)), f).toEqual([640, 640]);
  });
  it('a case picture at the top of a page can be asked for at once', () => {
    expect(caseArt({ img: '/assets/cases/starter.webp' }, '', true)).toContain('loading="eager"');
    expect(read('src/views/home.ts')).toMatch(/float-case f\$\{i\}">\$\{caseArt\(c, '', true\)\}/);          // the cases in the first slide of the home page
  });
  it('the home page pictures carry their real sizes', () => {
    const src = read('src/views/home.ts');
    for (const tag of src.match(/<img [^>]*>/g) ?? []) { expect(tag, tag).toMatch(/ width="\d+"/); expect(tag, tag).toMatch(/ height="\d+"/); }
    const dir = resolve(root, 'public/assets/home');
    for (const f of readdirSync(dir).filter(n => n.endsWith('.webp'))) expect(webpSize(resolve(dir, f)), f).toEqual(f === 'community.webp' ? [560, 400] : [480, 340]);
    expect(src).toContain('community.webp" alt="" width="560" height="400"');
    expect(src).toMatch(/\.webp" alt="" width="480" height="340"/);
  });
  it('a profile picture has the size of its circle', () => {
    state.name = 'Mirage'; state.avatar = 'https://avatars.steamstatic.com/x.jpg';
    try { expect(avatar('Mirage', 44)).toMatch(/<img [^>]*width="44" height="44"/); } finally { state.avatar = ''; }
  });
});

describe('the page shell', () => {
  it('the page area fills the screen before its page is drawn, so the footer starts below the screen', () => {
    const rule = /\n\.view \{[^}]*\}/.exec(read('src/css/app.css'))?.[0] ?? '';
    expect(rule).toMatch(/min-height:\s*100vh/);
  });
  it('the footer is drawn after the first page, and a page drawn again in place keeps the reader where they were', () => {
    const app = read('src/app.ts');
    expect(app).toMatch(/void route\(\)\.finally\(renderFooter\)/);
    expect(app.match(/renderFooter\(/g)).toBeNull();                                  // nowhere else, in particular not before the first page
    expect(app).toMatch(/const keepY = redraw && hash === shownPath \? window\.scrollY : 0;/);
    expect(app).toMatch(/if \(!keepY\) window\.scrollTo\(0, 0\);/);
  });
  it('the two start-up fonts are fetched at once (the build gives them their fingerprinted address)', () => {
    const html = read('index.html');
    for (const font of ['inter/files/inter-latin-wght-normal.woff2', 'oxanium/files/oxanium-latin-wght-normal.woff2'])
      expect(html).toMatch(new RegExp(`<link rel="preload" as="font" type="font/woff2" href="/node_modules/@fontsource-variable/${font}" crossorigin>`));
  });
});
