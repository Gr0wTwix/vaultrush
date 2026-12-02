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
        await page.goto(path);                                                // a real address, opened directly (as from a bookmark or search result)
        await page.locator('#view > *').first().waitFor();
        await page.waitForTimeout(700);                                       // let the page settle (reels, tickers, pictures)
        expect(await overflowing(page)).toEqual([]);
        expect(errors).toEqual([]);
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
