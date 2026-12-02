// Every page, at phone and at desktop width: nothing sticks out sideways past the screen, and the page logs no errors.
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

for (const [name, viewport] of Object.entries(SIZES)) {
  test.describe(name, () => {
    test.use({ viewport });
    for (const path of PAGES) {
      test(`${path} fits the screen and logs no errors`, async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.message));
        page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
        await page.goto(`/#${path}`);
        await page.locator('#view > *').first().waitFor();
        await page.waitForTimeout(700);                                       // let the page settle (reels, tickers, pictures)
        expect(await overflowing(page)).toEqual([]);
        expect(errors).toEqual([]);
      });
    }
  });
}
