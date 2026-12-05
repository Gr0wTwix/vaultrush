// Player cards and the cards in the chat (0035): what a card shows, hidden cards, visitors, Ignore, the privacy settings on the server, the
// rare-drop rule and its card, and the delay that keeps the chat from giving a case result away.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const srv = vi.hoisted(() => ({ me: 'me-uid', calls: [] as [string, any][], card: null as any, privacy: { card_hidden: false, anonymous: false } }));
vi.mock('../src/backend.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/backend.js')>()),
  call: async (fn: string, args: any) => {
    srv.calls.push([fn, args]);
    if (fn === 'player_card') return srv.card;
    if (fn === 'my_privacy') return srv.privacy;
    if (fn === 'set_privacy') return srv.privacy;
    throw new Error(`unexpected ${fn}`);
  },
}));
vi.mock('../src/live.js', async importOriginal => ({ ...(await importOriginal<typeof import('../src/live.js')>()), liveMe: () => srv.me }));

import { cardHtml, openPlayerCard, setPrivacy, syncPrivacy } from '../src/player-card.js';
import { DROP_DELAY_MS, dropCardHtml, isRareDrop } from '../src/chat-cards.js';
import { CASES } from '../src/data.js';
import { state } from '../src/state.js';

const flush = () => new Promise(r => setTimeout(r, 0));
beforeEach(() => { document.body.innerHTML = '<div id="toasts"></div>'; srv.calls = []; srv.me = 'me-uid'; state.blocked = []; state.name = 'Me'; });
afterEach(() => { document.querySelectorAll('.modal-back, [role="dialog"]').forEach(e => e.remove()); });

describe('a player card', () => {
  const it0 = CASES[0]!.entries[0]!.item;
  it('shows level, join month, favourite game and biggest case drop', () => {
    const html = cardHtml('Nova', { name: 'Nova', hidden: false, xp: 400, joined: '2026-11', favourite: 'crash', biggest: { item: it0.id, value: it0.value, case: CASES[0]!.id } }, true);
    expect(html).toContain('Level 6');                                         // sqrt(400 / 10)
    expect(html).toContain('Nov 2026');
    expect(html).toContain('Crash');
    expect(html).toContain(it0.weapon);
    expect(html).toContain(`/case/${CASES[0]!.id}`);
  });
  it('a hidden card, an unknown name and a visitor each get their own short text', () => {
    expect(cardHtml('Nova', { name: 'Nova', hidden: true }, true)).toMatch(/keeps their card private/);
    expect(cardHtml('frostbyte', null, true)).toMatch(/No player card/);
    const visitor = cardHtml('Nova', null, false);
    expect(visitor).toMatch(/Log in to see player cards/); expect(visitor).toContain('data-auth-open="login"');
  });
  it('opening one asks the database for a signed-in player only, and Ignore hides that player', async () => {
    srv.card = { name: 'Nova', hidden: false, xp: 10, joined: '2026-11', favourite: 'plinko', biggest: null };
    await openPlayerCard('Nova');
    expect(srv.calls).toEqual([['player_card', { p_name: 'Nova' }]]);
    expect(document.body.textContent).toContain('Plinko');
    (document.querySelector('#pcIgnore') as HTMLButtonElement).click();
    expect(state.blocked).toEqual(['Nova']);
    expect(document.querySelector('#pcIgnore')!.textContent).toBe('Stop ignoring');
    srv.calls = []; srv.me = '';                                               // a visitor: no request at all
    await openPlayerCard('Quill');
    expect(srv.calls).toEqual([]);
  });
});

describe('privacy settings on the server', () => {
  it('after sign-in the account\'s settings replace the browser\'s; a change is saved on the server too', async () => {
    srv.privacy = { card_hidden: true, anonymous: true };
    state.ui.anonymous = false; state.ui.cardHidden = false;
    await syncPrivacy();
    expect(state.ui.anonymous).toBe(true); expect(state.ui.cardHidden).toBe(true);
    await setPrivacy({ cardHidden: false });
    expect(state.ui.cardHidden).toBe(false);
    expect(srv.calls.at(-1)).toEqual(['set_privacy', { p_card_hidden: false, p_anonymous: null }]);
  });
});

describe('rare drops in the chat', () => {
  it('the rule: a chance of 1% or less and worth more than 75 coins', () => {
    expect(isRareDrop(0.005, 80)).toBe(true);
    expect(isRareDrop(0.01, 75.01)).toBe(true);
    expect(isRareDrop(0.0101, 500)).toBe(false);
    expect(isRareDrop(0.001, 75)).toBe(false);
  });
  it('the card shows the case, the chance, the level and the name, and links to the case; Anonymous is not clickable', () => {
    const c = CASES[0]!, e = c.entries[0]!;
    const html = dropCardHtml('Fishy', { item: e.item.id, value: 120, chance: 0.005, case: c.id, xp: 360 }, 7);
    expect(html).toContain('0.50%'); expect(html).toContain('>6<'); expect(html).toContain('data-player="Fishy"');
    expect(html).toContain(`href="/case/${c.id}"`);
    const anon = dropCardHtml('Anonymous', { item: e.item.id, value: 120, chance: 0.0004, case: c.id, xp: null });
    expect(anon).toContain('0.040%'); expect(anon).not.toContain('data-player'); expect(anon).not.toContain('class="lvl"');
  });
  it('a fresh card waits about as long as the reel spins', () => { expect(DROP_DELAY_MS).toBeGreaterThanOrEqual(4000); expect(DROP_DELAY_MS).toBeLessThanOrEqual(8000); void flush; });
});
