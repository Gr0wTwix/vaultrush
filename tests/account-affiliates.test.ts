// The Affiliates tab of the account window. Nothing on the site reads a referral link, counts referred players or pays a kickback, so the tab
// must not offer a link to share, a balance to cash out or a tier the player is "on": it says that the program is not available yet.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetAccount, state } from '../src/state.js';
import { openAccount } from '../src/account.js';

beforeEach(() => { document.body.innerHTML = ''; resetAccount(); state.name = 'Mirage'; });
afterEach(() => { document.querySelector<HTMLElement>('.modal-x, [data-close]')?.click(); document.body.innerHTML = ''; });

describe('the Affiliates tab', () => {
  it('says the program is not available yet and offers nothing that does not work', () => {
    openAccount('affiliates');
    const pane = document.querySelector('#acPane') as HTMLElement;
    expect(pane.textContent).toMatch(/not available yet/i);
    expect(pane.querySelector('input')).toBeNull();                                   // no referral link to copy
    expect(pane.innerHTML).not.toContain('?ref=');
    expect(pane.textContent).not.toMatch(/Cash out/i);
    expect(pane.querySelector('.ac-tiers .on')).toBeNull();                           // nobody is on a tier of a program that does not run
    expect([...pane.querySelectorAll('button')].filter(b => !b.disabled)).toHaveLength(0);
  });
  it('still shows the planned tiers, marked as a plan', () => {
    openAccount('affiliates');
    const pane = document.querySelector('#acPane') as HTMLElement;
    expect(pane.querySelector('.ac-tier-h')!.textContent).toMatch(/planned/i);
    expect(pane.querySelectorAll('.ac-tiers > div')).toHaveLength(5);
  });
});
