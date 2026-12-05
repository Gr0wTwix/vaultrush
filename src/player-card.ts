// Player cards (0035): click a player's name (chat, bets table, battles, Crash and Double players) to see their level, the month they joined,
// their favourite game and their biggest case drop. Only signed-in players can open cards; a player can hide theirs (Account > Options).
// Also: the two privacy settings that live on the server since 0035, "Anonymous mode" and "Hide my player card".
import { call } from './backend.js';
import { liveMe } from './live.js';
import { emit, levelFromXp, save, state } from './state.js';
import { avatar, esc, itemArt, money, modal, toast } from './ui.js';
import { CASE, ITEM } from './data.js';
import { ensureItems } from './catalogue.js';

export interface PlayerCard { name: string; hidden: boolean; xp?: number; joined?: string; favourite?: string | null; biggest?: { item: string; value: number; case: string } | null }

const GAME_NAMES: Record<string, string> = { cases: 'Cases', battles: 'Case battles', crash: 'Crash', double: 'Double', plinko: 'Plinko', mines: 'Mines', coinflip: 'Coinflip', upgrade: 'Upgrade' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const joinedText = (ym?: string): string => { const m = /^(\d{4})-(\d{2})$/.exec(ym ?? ''); return m ? `Joined ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : ''; };

/** Asks the database for a card. null: no such player (a bot, a made-up name, a deleted account). */
export const fetchPlayerCard = (name: string): Promise<PlayerCard | null> => call<PlayerCard | null>('player_card', { p_name: name });

/** The card's inside, given what the database answered. Exported for the tests. */
export function cardHtml(name: string, c: PlayerCard | null, signedIn: boolean): string {
  const head = `<div class="pc-head">${avatar(name, 56)}<div><h2 class="pc-name">${esc(name)}</h2>${c && !c.hidden && c.xp != null ? `<span class="pc-level">Level ${levelFromXp(c.xp)}</span>` : ''}</div></div>`;
  if (!signedIn) return `${head}<p class="muted">Log in to see player cards.</p><div class="pc-actions"><a href="#" class="btn btn-primary" data-auth-open="login">Log in</a></div>`;
  if (!c) return `${head}<p class="muted">No player card for this name (a house bot or a simulated player).</p>`;
  if (c.hidden) return `${head}<p class="muted">This player keeps their card private.</p>`;
  const it = c.biggest ? ITEM[c.biggest.item] : undefined, cs = c.biggest ? CASE[c.biggest.case] : undefined;
  const big = c.biggest
    ? `<div class="pc-big"><div class="pc-big-art">${it ? itemArt(it) : ''}</div><div><small class="muted">Biggest case drop</small><b>${it ? `${esc(it.weapon)} | ${esc(it.skin)}` : esc(c.biggest.item)}</b>
       <span>${money(c.biggest.value)}${cs ? ` · from <a href="/case/${esc(cs.id)}">${esc(cs.name)}</a>` : ''}</span></div></div>`
    : '<p class="muted small">No case drops yet.</p>';
  return `${head}<dl class="pc-facts"><div><dt>Joined</dt><dd>${esc(joinedText(c.joined).replace('Joined ', '')) || '–'}</dd></div><div><dt>Favourite game</dt><dd>${c.favourite ? esc(GAME_NAMES[c.favourite] ?? c.favourite) : '–'}</dd></div></dl>${big}`;
}

/** Opens a player's card. The card also offers "Ignore" (hides their chat messages), which used to be what a click on a name did. */
export async function openPlayerCard(name: string): Promise<void> {
  if (!name || name === 'Anonymous') return;
  const self = name === state.name, signedIn = !!liveMe();
  const m = modal(`<div class="player-card" aria-busy="true"><div class="pc-body">${cardHtml(name, null, signedIn).split('<p')[0]}<p class="muted">Loading…</p></div><div class="pc-actions" id="pcAct"></div></div>`, { label: `Player card: ${name}` });
  const act = m.el.querySelector('#pcAct') as HTMLElement;
  const drawIgnore = (): void => {
    if (self) { act.innerHTML = ''; return; }
    const ignored = state.blocked.includes(name);
    act.innerHTML = `<button class="btn btn-ghost" id="pcIgnore" type="button">${ignored ? 'Stop ignoring' : 'Ignore in chat'}</button>`;
    (act.querySelector('#pcIgnore') as HTMLButtonElement).onclick = () => {
      if (state.blocked.includes(name)) state.blocked = state.blocked.filter(n => n !== name);
      else state.blocked.push(name);
      save(); emit('ignored', name);
      toast(state.blocked.includes(name) ? `Ignoring ${name}` : `No longer ignoring ${name}`);
      drawIgnore();
    };
  };
  drawIgnore();
  let card: PlayerCard | null = null;
  if (signedIn) {
    try { card = await fetchPlayerCard(name); }
    catch { (m.el.querySelector('.pc-body') as HTMLElement).innerHTML = `${cardHtml(name, null, true).split('<p')[0]}<p class="muted">Could not load the card. Try again in a moment.</p>`; return; }
    if (card?.biggest && !ITEM[card.biggest.item]) await ensureItems([card.biggest.item]).catch(() => false);
  }
  const body = m.el.querySelector('.pc-body') as HTMLElement | null;
  if (!body) return;                                                     // closed while loading
  body.innerHTML = cardHtml(name, card, signedIn);
  m.el.querySelector('.player-card')?.removeAttribute('aria-busy');
}

/** Any element with data-player="<name>" opens that player's card when clicked. */
export function initPlayerCards(): void {
  document.addEventListener('click', e => {
    const t = (e.target as Element | null)?.closest?.('[data-player]') as HTMLElement | null;
    if (!t || e.defaultPrevented) return;
    e.preventDefault();
    void openPlayerCard(t.dataset.player ?? '');
  });
}

// ---- privacy settings on the server (0035) ----------------------------------------------------------------------------------
/** After sign-in: the account's settings from the server replace this browser's copy. Before 0035 nothing changes. */
export async function syncPrivacy(): Promise<void> {
  if (!liveMe()) return;
  try {
    const p = await call<{ card_hidden: boolean; anonymous: boolean } | null>('my_privacy');
    if (!p) return;
    state.ui.anonymous = !!p.anonymous; state.ui.cardHidden = !!p.card_hidden; save();
  } catch { /* the database has not run 0035: the browser's own setting stays */ }
}
/** Change one setting here and, for a signed-in player, on the server. */
export async function setPrivacy(change: { anonymous?: boolean; cardHidden?: boolean }): Promise<void> {
  if (change.anonymous !== undefined) state.ui.anonymous = change.anonymous;
  if (change.cardHidden !== undefined) state.ui.cardHidden = change.cardHidden;
  save();
  if (!liveMe()) return;
  try { await call('set_privacy', { p_card_hidden: change.cardHidden ?? null, p_anonymous: change.anonymous ?? null }); }
  catch { toast('Saved in this browser; the server could not be reached', 'error'); }
}
