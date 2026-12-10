// Every page, at phone and at desktop width: nothing sticks out sideways past the screen, the page logs no errors, and it does not jump while it
// loads (layout shift: before the page area kept its height, the footer crossed the screen on every load and scored about 0.75).
// (The unit tests run in happy-dom, which has no layout; this is what caught nothing before the Crash page broke on phones.)
import { expect, test, type Page } from '@playwright/test';

const PAGES = ['/', '/cases', '/case/starter', '/battles', '/battles/create', '/upgrade', '/crash', '/double', '/plinko', '/mines', '/coinflip',
  '/rewards', '/leaderboard', '/fair', '/rng', '/responsible', '/terms', '/privacy'];
const SIZES = { phone: { width: 375, height: 812 }, desktop: { width: 1440, height: 900 } };

/** Elements that reach past the right edge of the screen, other than ones inside a box that scrolls or clips them, or decoration. */
const overflowing = (page: Page): Promise<string[]> => page.evaluate(() => {
  const vw = document.documentElement.clientWidth, main = document.querySelector('main');
  if (!main) return ['no <main>'];
  return [...main.querySelectorAll<HTMLElement>('*')].filter(e => {
    const b = e.getBoundingClientRect();
    if (!(b.width > 0 && b.right > vw + 2)) return false;
    const st = getComputedStyle(e);
    if (st.position === 'fixed' || st.pointerEvents === 'none' || e.closest('[aria-hidden="true"]')) return false;
    for (let a = e.parentElement; a && a !== main; a = a.parentElement) { const s = getComputedStyle(a); if (s.overflowX !== 'visible') return false; }
    return true;
  }).slice(0, 5).map(e => `${e.tagName.toLowerCase()}.${String(e.className).split(' ')[0]} right=${Math.round(e.getBoundingClientRect().right)} > ${vw}`);
});

/** Records the page's layout shifts from its very start (the browser leaves out shifts right after a tap or a key). */
const watchShifts = (page: Page): Promise<unknown> => page.addInitScript(() => {
  (window as any).__shifts = [];
  new PerformanceObserver(list => { for (const e of list.getEntries() as any[]) if (!e.hadRecentInput) (window as any).__shifts.push({ t: e.startTime, v: e.value }); }).observe({ type: 'layout-shift', buffered: true });
});
/** Cumulative layout shift the way Chrome reports it: the worst burst (shifts less than 1 s apart, at most 5 s long). Good is 0.1 or less. */
const layoutShift = (page: Page): Promise<number> => page.evaluate(() => {
  let best = 0, cur = 0, start = 0, last = -1e9;
  for (const s of (window as any).__shifts as { t: number; v: number }[]) { if (s.t - last > 1000 || s.t - start > 5000) { cur = 0; start = s.t; } cur += s.v; last = s.t; best = Math.max(best, cur); }
  return best;
});

for (const [name, viewport] of Object.entries(SIZES)) {
  test.describe(name, () => {
    test.use({ viewport });
    for (const path of PAGES) {
      test(`${path} fits the screen, logs no errors and does not jump while loading`, async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.message));
        page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
        await watchShifts(page);
        await page.goto(path);                                                // a real address, opened directly (as from a bookmark or search result)
        await page.locator('#view > *').first().waitFor();
        await page.waitForTimeout(700);                                       // let the page settle (reels, tickers, pictures)
        expect(await overflowing(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(await layoutShift(page), 'layout shift while loading').toBeLessThan(0.1);
      });
    }
  });
}

test.describe('page addresses', () => {
  test('an old #/ link opens the page it meant, at its real address', async ({ page }) => {
    await page.goto('/#/crash');
    await expect(page).toHaveURL(/\/crash$/);
    await expect(page.locator('h1')).toHaveText(/Crash/);
    await expect(page).toHaveTitle('Crash · Vaultrush');
  });

  test('links move inside the page (no reload), and Back and Forward work', async ({ page }) => {
    await page.goto('/');
    await page.locator('#view > *').first().waitFor();
    await page.evaluate(() => { (window as any).__samePage = true; });     // gone if the page reloads
    await page.locator('.nav-link[data-nav="cases"]').first().click();
    await expect(page).toHaveURL(/\/cases$/);
    await page.locator('.case-card').first().click();
    await expect(page).toHaveURL(/\/case\/[\w-]+$/);
    expect(await page.evaluate(() => (window as any).__samePage)).toBe(true);
    await page.goBack();
    await expect(page).toHaveURL(/\/cases$/);
    await expect(page.locator('#grid .case-card').first()).toBeVisible();
    await page.goForward();
    await expect(page).toHaveURL(/\/case\/[\w-]+$/);
    expect(await page.evaluate(() => (window as any).__samePage)).toBe(true);
  });

  test('an unknown address shows "Page not found"', async ({ page }) => {
    await page.goto('/no-such-page');
    await expect(page.locator('#view h2')).toHaveText('Page not found');
  });
});

// The build's own files (scripts, styles, fonts) have a fingerprint in their name and live in /immutable/, the one folder the host may cache for a
// year (vercel.json). Pictures with fixed names stay under /assets/ and elsewhere, outside it.
test.describe('build files', () => {
  test('scripts, styles and fonts all come from /immutable/, with a fingerprint in the name; pictures do not', async ({ page }) => {
    const built: string[] = [], pictures: string[] = [];
    page.on('request', r => {
      const u = new URL(r.url());
      if (u.origin !== new URL(page.url() === 'about:blank' ? 'http://localhost:4180' : page.url()).origin) return;
      if (['script', 'stylesheet', 'font'].includes(r.resourceType())) built.push(u.pathname);
      if (r.resourceType() === 'image') pictures.push(u.pathname);
    });
    await page.goto('/cases');
    await page.locator('#grid .case-card').first().waitFor();
    await page.waitForTimeout(500);
    expect(built.length).toBeGreaterThan(3);
    for (const p of built) expect(p, p).toMatch(/^\/immutable\/[\w.-]+-[\w-]{8}\.(js|css|woff2)$/);
    expect(pictures.some(p => p.startsWith('/assets/cases/'))).toBe(true);
    for (const p of pictures) expect(p, p).not.toMatch(/^\/immutable\//);
  });
  test('no source map is published', async ({ page, request }) => {
    await page.goto('/');
    const src = await page.locator('script[type="module"][src]').first().getAttribute('src');
    expect(src).toMatch(/^\/immutable\/index-[\w-]{8}\.js$/);
    const js = await (await request.get(src!)).text();
    expect(js).not.toContain('sourceMappingURL');
    // the preview server answers unknown addresses with the page itself, so the check is that no map file comes back
    const map = await request.get(`${src}.map`);
    expect((map.headers()['content-type'] ?? '')).not.toMatch(/json/);
  });
});

// The phone bet bar (src/betbar.ts): a game's own stake field and main button, moved into a bar that stays just above the bottom menu.
// Checked at three phone widths: the main button is inside the screen and above the menu, it is big enough for a thumb, nothing sticks out
// sideways, there is one of it (the game's own, not a copy), and at the end of the page the bar rests above the footer instead of covering it.
test.describe('the phone bet bar', () => {
  const DOCKED: Record<string, string> = { '/crash': '#actBtn', '/double': '[data-bet="green"]', '/plinko': '#drop', '/mines': '#act', '/upgrade': '#upBtn', '/case/starter': '#openBtn', '/battles/create': '#createBtn' };
  for (const [width, height] of [[360, 780], [390, 844], [430, 932]] as const) {
    test.describe(`${width} px wide`, () => {
      test.use({ viewport: { width, height }, hasTouch: true });
      for (const [path, main] of Object.entries(DOCKED)) {
        test(`${path}: the main button is in reach, and the end of the page stays free`, async ({ page }) => {
          await watchShifts(page);
          await page.goto(path);
          await page.locator('#view > *').first().waitFor();
          await expect(page.locator(`.betbar ${main}`)).toBeVisible();
          await page.locator('#footer > *').first().waitFor();
          const at = await page.evaluate(sel => {
            const b = document.querySelector(`.betbar ${sel}`)!.getBoundingClientRect(), nav = document.querySelector('#sidebar')!.getBoundingClientRect();
            return { top: b.top, bottom: b.bottom, height: b.height, navTop: nav.top, sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth, copies: document.querySelectorAll(sel).length };
          }, main);
          expect(at.top).toBeGreaterThanOrEqual(0);
          expect(at.bottom).toBeLessThanOrEqual(at.navTop + 1);
          expect(at.height).toBeGreaterThanOrEqual(44);
          expect(at.sideways).toBe(0);
          expect(at.copies).toBe(1);
          await page.waitForTimeout(500);
          expect(await layoutShift(page), 'layout shift while loading, with the bar in place').toBeLessThan(0.1);
          await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
          await page.waitForTimeout(250);
          const end = await page.evaluate(() => {
            const bar = document.querySelector('.betbar')!.getBoundingClientRect(), foot = document.querySelector('#footer')!, nav = document.querySelector('#sidebar')!.getBoundingClientRect();
            return { barBottom: bar.bottom, footTop: foot.getBoundingClientRect().top, lastBottom: foot.lastElementChild!.getBoundingClientRect().bottom, navTop: nav.top };
          });
          expect(end.barBottom).toBeLessThanOrEqual(end.footTop + 1);              // the bar has come to rest above the footer
          expect(end.lastBottom).toBeLessThanOrEqual(end.navTop + 1);               // and the footer's last line is readable above the menu
        });
      }
      test('Coinflip and the battle lobby have no bar: their controls are at the top of the page', async ({ page }) => {
        for (const [path, sel] of [['/coinflip', '.cf-make'], ['/battles', '#goCreate']] as const) {
          await page.goto(path);
          await page.locator('#view > *').first().waitFor();
          await expect(page.locator('.betbar')).toHaveCount(0);
          const box = await page.locator(sel).first().boundingBox();
          expect(box!.y + box!.height).toBeLessThan(height - 62);
        }
      });
    });
  }
  test('a wide screen has no bar and the controls stay in their panel', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/crash');
    await page.locator('#view > *').first().waitFor();
    await expect(page.locator('.betbar')).toHaveCount(0);
    await expect(page.locator('.panel.controls #actBtn')).toBeVisible();
    await expect(page.locator('.panel.controls #amt')).toBeVisible();
  });
});
