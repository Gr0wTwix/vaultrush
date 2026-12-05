// Cards in the chat (0035): a rare case drop announced by the database, and a battle shared by a player. The drop card shows the case, the chance
// in large type, the player's level and name, and the item, with a short entrance animation. The battle card shows the format and mode, the
// cost, the seats and the state, and links to the battle.
import { CASE, ITEM, RARITY } from './data.js';
import { ensureItems } from './catalogue.js';
import { FORMATS } from './battle-math.js';
import { getLiveBattle, type LiveBattle } from './live.js';
import { levelFromXp } from './state.js';
import { avatar, caseArt, esc, itemArt, money } from './ui.js';

/** A case drop is announced when its chance is at most 1% and it is worth more than 75 coins (the same rule as the database, 0035). */
export const RARE_CHANCE = 0.01;
export const RARE_VALUE = 75;
export const isRareDrop = (chance: number, value: number): boolean => chance <= RARE_CHANCE && value > RARE_VALUE;
/** The opener's reel is still spinning when the database posts the card: fresh cards wait this long, so the chat does not spoil the result. */
export const DROP_DELAY_MS = 6000;

export interface DropMeta { item: string; value: number; chance: number; case: string; xp?: number | null }
const pct = (c: number): string => `${(c * 100).toFixed(c < 0.001 ? 3 : 2)}%`;
const MODE_LABEL: Record<string, string> = { normal: 'Normal', crazy: 'Crazy', terminal: 'Terminal', jackpot: 'Jackpot', crazyjackpot: 'Crazy Jackpot', pointrush: 'Point Rush', group: 'Group' };

/** The rare-drop card. The item art is filled in later when the item is not bundled (see fillDropArt). */
export function dropCardHtml(name: string, d: DropMeta, id = 0): string {
  const it = ITEM[d.item], cs = CASE[d.case], color = it ? RARITY[it.rarity]?.color ?? '#c6ff3d' : '#c6ff3d';
  const what = it ? `${it.weapon} | ${it.skin}` : d.item;
  const lvl = d.xp != null ? `<span class="lvl">${levelFromXp(d.xp)}</span>` : '';
  const who = name === 'Anonymous' ? '<span class="dc-name">Anonymous</span>' : `<span class="dc-name" data-player="${esc(name)}" role="button" tabindex="0">${esc(name)}</span>`;
  return `<div class="msg msg-drop" data-id="${Number(id)}"><a class="drop-card" href="${cs ? `/case/${esc(cs.id)}` : '/cases'}" style="--rc:${color}"
      title="${esc(`${name} unboxed ${what}${cs ? ` from ${cs.name}` : ''} (${pct(d.chance)}, ${d.value} coins)`)}" aria-label="${esc(`Rare drop: ${name} unboxed ${what}, chance ${pct(d.chance)}`)}">
    <span class="dc-case">${cs ? caseArt(cs) : ''}</span>
    <span class="dc-mid"><b class="dc-pct">${pct(d.chance)}</b><span class="dc-user">${lvl}${who}</span></span>
    <span class="dc-item" data-item="${esc(d.item)}">${it ? itemArt(it) : ''}</span></a></div>`;
}
/** An item from the full catalogue (not bundled): fetch it, then draw its picture and colour into the card. */
export function fillDropArt(el: Element, itemId: string): void {
  if (ITEM[itemId]) return;
  void ensureItems([itemId]).then(ok => {
    const it = ITEM[itemId], box = el.querySelector('.dc-item'), card = el.querySelector('.drop-card') as HTMLElement | null;
    if (!ok || !it || !box || !card) return;
    box.innerHTML = itemArt(it);
    card.style.setProperty('--rc', RARITY[it.rarity]?.color ?? '#c6ff3d');
  }).catch(() => {});
}

/** The battle card: drawn empty, then filled from the battle itself (names only for a visitor, 0033). */
export function battleCardHtml(name: string, battleId: string, id = 0): string {
  return `<div class="msg msg-battle" data-id="${Number(id)}">${avatar(name, 26)}<div class="msg-body"><div class="msg-user"><span class="msg-name" data-u="${esc(name)}" data-player="${esc(name)}">${esc(name)}</span></div>
    <a class="battle-card" href="/battle/${esc(battleId)}" data-battle="${esc(battleId)}"><span class="bc-case"></span><span class="bc-mid"><b class="bc-title">Case battle</b><span class="bc-sub muted small">Loading…</span></span><span class="bc-seats"></span><span class="bc-arrow" aria-hidden="true">›</span></a></div></div>`;
}
const battles = new Map<string, Promise<LiveBattle | null>>();
export function fillBattleCard(el: Element, battleId: string): void {
  const card = el.querySelector('.battle-card'); if (!card) return;
  if (!battles.has(battleId)) battles.set(battleId, getLiveBattle(battleId).catch(() => null));
  void battles.get(battleId)!.then(b => {
    if (!b) { card.querySelector('.bc-sub')!.textContent = 'This battle is no longer available'; return; }
    const f = FORMATS[b.format], cost = b.case_ids.reduce((s, id) => s + (CASE[id]?.price ?? 0), 0);
    const filled = (b.seats ?? []).filter(Boolean).length, size = f?.size ?? (b.seats ?? []).length;
    const state = b.outcome ? 'Finished' : b.status === 'running' ? 'Running' : b.status === 'cancelled' ? 'Cancelled' : 'Waiting for players';
    const first = CASE[b.case_ids[0] ?? ''];
    (card.querySelector('.bc-case') as HTMLElement).innerHTML = first ? caseArt(first) : '';
    card.querySelector('.bc-title')!.textContent = `${f?.label ?? b.format} ${MODE_LABEL[b.mode] ?? b.mode}`;
    (card.querySelector('.bc-sub') as HTMLElement).innerHTML = `${money(Math.round(cost * 100) / 100)} · ${b.case_ids.length} round${b.case_ids.length === 1 ? '' : 's'} · ${state}`;
    card.querySelector('.bc-seats')!.textContent = `${filled}/${size}`;
    (card as HTMLElement).title = `${state}: open the battle`;
  });
}
