import { standings, msToReset, PRIZES, setRealRace, demoWeek, weekLabel, type WeeklyBoard, type WeekRow } from '../race.js';
import { dailyRace, dailyRacePrev, backendEnabled } from '../backend.js';
import { serverWallet } from '../wallet.js';
import { todayKey, DAY, isAuthed, state } from '../state.js';
import { $, esc, fmt, money, icon, avatar, guestCard } from '../ui.js';
import { races, weeklyRace, type Race } from '../events.js';

const pad = n => String(n).padStart(2, '0');
const GAME_NAME: Record<string, string> = { cases: 'Cases', battles: 'Battles', upgrade: 'Upgrade', crash: 'Crash', double: 'Double', plinko: 'Plinko', mines: 'Mines', coinflip: 'Coinflip' };
const timeLeft = (iso: string): string => {
  const ms = Date.parse(iso) - Date.now(); if (ms <= 0) return 'ended';
  const h = Math.floor(ms / 3600000), d = Math.floor(h / 24);
  return d ? `${d}d ${h % 24}h left` : `${h}h ${Math.floor((ms % 3600000) / 60000)}m left`;
};
/** Races run by staff (migration 0024): their own window, prizes and games. Shown under the daily race. */
export function eventRaces(list: Race[]): string {
  if (!list.length) return '';
  const when = (r: Race): string => (r.state === 'upcoming' ? `starts ${new Date(r.starts_at).toLocaleString()}` : r.state === 'running' ? timeLeft(r.ends_at) : r.state === 'paid' ? 'prizes paid' : 'ended, prizes coming');
  return `<div class="panel ev-races"><div class="panel-head"><h2>${icon('race')} Special races</h2></div>${list.map(r => `<section class="ev-race" data-race="${Number(r.id)}">
    <div class="ev-race-head"><div><b>${esc(r.name)}</b><span class="muted small">${esc(when(r))} · ${r.games.length ? esc(r.games.map(g => GAME_NAME[g] ?? g).join(', ')) : 'every game counts'}</span></div>
      <div class="ev-pool"><span class="muted small">Prize pool</span>${money(r.pool)}</div></div>
    <table class="bets"><tbody>${r.top.slice(0, 10).map(t => `<tr class="${isAuthed() && t.name === state.name ? 'mine' : ''}"><td>${t.rank}</td><td class="user-cell">${avatar(t.name, 22)}<span>${esc(t.name)}</span></td><td>${money(t.wagered)}</td><td>${t.prize ? money(t.prize) : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Nobody has played yet. Be the first.</td></tr>'}</tbody></table>
    ${r.me && r.me.rank > 10 ? `<p class="muted small">You: #${r.me.rank}, ${fmt(r.me.wagered)} wagered.</p>` : ''}</section>`).join('')}</div>`;
}

/** Which board is shown. Kept while the page is drawn again in place (sign-in, live play switching on). */
let tab: 'daily' | 'weekly' = 'daily';

/** The weekly board (migration 0040). On a site with a database it is what the database answers, for players and visitors alike, and nothing
 *  else; `null` means it could not answer. Only the browser-only demo has simulated players, and says so. */
function weeklyHtml(w: WeeklyBoard | null | undefined): string {
  if (w === undefined) return '<div class="panel empty"><p class="muted">Loading this week\'s race…</p></div>';
  if (w === null) return '<div class="panel empty"><h2>The weekly race is not available right now</h2><p class="muted">The standings could not be loaded. Try again in a moment.</p></div>';
  const shown = w.top.slice(0, 10), mine = w.top.find(r => r.me);
  const below = w.me && !shown.some(r => r.me) ? { rank: w.me.rank, name: mine?.name ?? state.name, wagered: w.me.wagered, me: true } : null;
  const tenth = shown.length === 10 ? shown[9]!.wagered : 0;
  const row = (r: WeekRow, extra = ''): string => `<tr class="${r.me ? 'mine' : ''}"><td>${r.rank}</td><td class="user-cell">${avatar(r.name, 22)}<span>${esc(r.name)}${r.me ? ' (you)' : ''}</span></td><td>${money(r.wagered)}${extra}</td></tr>`;
  return `
    <p class="muted race-rules">Every coin you wager from Monday to Sunday counts, in every game. The week turns over on Monday at 00:00 UTC. ${w.prizes.length ? `The top ${w.prizes.length} share ${fmt(w.prizes.reduce((a, b) => a + b, 0))} coins.` : 'There is no prize pool for the weekly race yet: it is for the standings.'}</p>
    ${isAuthed() ? '' : guestCard('Sign in to enter this week\'s race', 'Every coin you wager this week counts. Create a free account to appear on the board.')}
    ${w.simulated ? '<p class="muted small race-demo"><span class="tag">Demo</span> The other players on this board are simulated.</p>' : '<p class="muted small race-demo">Real players: every finished game of the week counts with its stake.</p>'}
    <section class="race-head panel"><div><span class="muted small">This week</span><b class="race-week">${weekLabel(w.startsAt)}</b></div><div class="countdown" id="cd"></div></section>
    <div class="panel"><div class="table-wrap"><table class="bets"><thead><tr><th>#</th><th>Player</th><th>Wagered</th></tr></thead><tbody id="weekRows">
      ${shown.map(r => row(r)).join('') || '<tr><td colspan="3" class="muted">No wagers yet this week. The first finished game takes first place.</td></tr>'}
      ${below ? row(below, tenth > below.wagered ? `<span class="muted small"> · ${fmt(Math.round((tenth - below.wagered + 0.01) * 100) / 100)} more for the top 10</span>` : '') : ''}
    </tbody></table></div></div>
    ${w.last.length ? `<div class="panel week-last"><div class="panel-head"><h2>Last week's top ${w.last.length}</h2></div><div class="prev-winners">${w.last.map(p => `<div class="prev">${avatar(p.name, 30)}<div><b>${esc(p.name)}</b><span class="muted small">#${p.rank} · ${money(p.wagered)} wagered</span></div></div>`).join('')}</div></div>` : ''}`;
}

export function render(el) {
  let evs: Race[] = [];
  let week: WeeklyBoard | null | undefined = backendEnabled() ? undefined : demoWeek();       // undefined: asked, not answered yet
  const dailyHtml = (): string => {
    const list = standings();
    const top3 = list.slice(0, 3), rest = list.slice(3, 10), me = list.find(p => p.me);
    const prev = standings(todayKey(Date.now() - DAY), Date.parse(`${todayKey()}T00:00:00Z`) - 1).slice(0, 3);
    return `
      <p class="muted race-rules">Every coin you wager today counts. The top 10 share a ${fmt(PRIZES.reduce((a, b) => a + b, 0))} coin prize pool when the day ends (00:00 UTC). Prizes are paid the next time you visit.</p>
      ${isAuthed() ? '' : guestCard('Sign in to enter today\'s race', 'Every coin you wager today counts. Create a free account to appear on the board.')}
      ${serverWallet() ? '<p class="muted small race-demo">Real players: every coin staked in any game counts.</p>' : '<p class="muted small race-demo"><span class="tag">Demo</span> The other players on this board are simulated.</p>'}
      <section class="race-head panel"><div><span class="muted small">Prize pool</span>${money(PRIZES.reduce((a, b) => a + b, 0), 'big')}</div><div class="countdown" id="cd"></div></section>
      <section class="podium">${[1, 0, 2].map(i => { const p = top3[i]; return p ? `<div class="pod pod-${i + 1} ${p.me ? 'mine' : ''}">${avatar(p.name, 46)}<b>${esc(p.name)}</b><span class="muted small">${money(p.wagered)} wagered</span><div class="pod-prize">${money(p.prize)}</div><div class="pod-rank">${i + 1}</div></div>` : ''; }).join('')}</section>
      <div class="panel"><div class="table-wrap"><table class="bets"><thead><tr><th>#</th><th>Player</th><th>Wagered</th><th>Prize</th></tr></thead><tbody>
        ${rest.map(p => `<tr class="${p.me ? 'mine' : ''}"><td>${p.rank}</td><td class="user-cell">${avatar(p.name, 22)}<span>${esc(p.name)}</span></td><td>${money(p.wagered)}</td><td>${money(p.prize)}</td></tr>`).join('')}
        ${me && me.rank > 10 ? `<tr class="mine"><td>${me.rank}</td><td class="user-cell">${avatar(me.name, 22)}<span>${esc(me.name)} (you)</span></td><td>${money(me.wagered)}</td><td class="muted">wager ${fmt(Math.max(0, list[9].wagered - me.wagered + 0.01))} more for top 10</td></tr>` : ''}
      </tbody></table></div></div>
      <div class="panel"><div class="panel-head"><h2>Yesterday's winners</h2></div><div class="prev-winners">${prev.map(p => `<div class="prev">${avatar(p.name, 30)}<div><b>${esc(p.name)}</b><span class="muted small">#${p.rank} · ${money(p.prize)}</span></div></div>`).join('')}</div></div>${eventRaces(evs)}`;
  };
  const draw = (): void => {
    const held = (document.activeElement as HTMLElement | null)?.closest?.('.race-tabs') ? tab : '';      // the keyboard was on the switch: keep it there
    const pick = (k: 'daily' | 'weekly', label: string): string => `<button type="button" data-tab="${k}" class="${tab === k ? 'active' : ''}" aria-pressed="${tab === k}">${label}</button>`;
    el.innerHTML = `
      <div class="page-head race-top"><h1>${icon('trophy')} ${tab === 'daily' ? 'Daily race' : 'Weekly race'}</h1>
        <div class="seg race-tabs" role="group" aria-label="Which race">${pick('daily', 'Daily')}${pick('weekly', 'Weekly')}</div></div>
      ${tab === 'daily' ? dailyHtml() : weeklyHtml(week)}`;
    el.querySelectorAll('.race-tabs button').forEach(b => { (b as HTMLElement).onclick = () => { tab = (b as HTMLElement).dataset.tab as 'daily' | 'weekly'; if (tab === 'weekly') loadWeek(); draw(); tick(); (el.querySelector(`.race-tabs [data-tab="${tab}"]`) as HTMLElement | null)?.focus(); }; });
    if (held) (el.querySelector(`.race-tabs [data-tab="${held}"]`) as HTMLElement | null)?.focus();
  };
  const tick = () => {
    const cd = $('#cd', el);
    if (!cd) return;
    if (tab === 'weekly') {
      if (!week) return;
      const ms = Math.max(0, week.endsAt - Date.now());
      const d = Math.floor(ms / 86400000), h = Math.floor((ms % 86400000) / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000);
      cd.innerHTML = `<span class="muted small">Ends in</span><b>${d}<small>d</small> ${pad(h)}<small>h</small> ${pad(m)}<small>m</small> ${pad(s)}<small>s</small></b>`;
      return;
    }
    const ms = msToReset();
    const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000);
    cd.innerHTML = `<span class="muted small">Ends in</span><b>${pad(h)}<small>h</small> ${pad(m)}<small>m</small> ${pad(s)}<small>s</small></b>`;
  };
  let alive = true;
  /** The weekly board is asked for only while it is the one on screen. */
  const loadWeek = (): void => {
    if (backendEnabled()) void weeklyRace().then(w => { if (!alive) return; week = w; if (tab === 'weekly') { draw(); tick(); } });
    else week = demoWeek();
  };
  const load = async (): Promise<void> => {
    if (tab === 'weekly') loadWeek();
    if (!serverWallet()) return;
    try {
      const [today, prev, special] = await Promise.all([dailyRace(), dailyRacePrev(), races()]);
      evs = special;
      setRealRace({ today: today.map(r => ({ name: r.display_name, wagered: r.wagered })), prev: prev.map(r => ({ name: r.display_name, wagered: r.wagered })) });
      if (alive && tab === 'daily') draw();
    } catch { /* keep showing what we have */ }
  };
  draw(); tick(); void load();
  const t1 = setInterval(tick, 1000), t2 = setInterval(() => { draw(); tick(); void load(); }, 20000);
  return () => { alive = false; clearInterval(t1); clearInterval(t2); };
}
