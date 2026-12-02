// Step F part 3 of the admin plan (migration 0028): the Risk page (abuse signals, and which accounts share a device or connection) and the
// Analytics page (activity, sign-ups, retention, games, lobbies; CSV export). Both only read. Who shares a device or connection needs
// risk.manage, is shown only on request, and every look is written to the audit log by the database.
import type { Analytics, RiskOverview, SharedGroup } from './api.js';
import { errorText } from './api.js';
import { $, coins, esc, when } from './dom.js';
import type { Page } from './pages.js';

const GAME: Record<string, string> = { cases: 'Cases', battles: 'Battles', upgrade: 'Upgrade', crash: 'Crash', double: 'Double', plinko: 'Plinko', mines: 'Mines', coinflip: 'Coinflip' };
const pct = (x: number | null | undefined): string => (x === null || x === undefined ? '–' : `${(x * 100).toFixed(1)}%`);
const who = (id: string, name: string): string => `<a href="#/players?id=${esc(id)}">${esc(name)}</a>`;
const period = (id: string, days: number, opts: number[]): string =>
  `<div class="row wrap"><label for="${id}">Period</label><select id="${id}" style="max-width:140px">${opts.map(d => `<option value="${d}" ${d === days ? 'selected' : ''}>${d} day${d === 1 ? '' : 's'}</option>`).join('')}</select></div>`;
const table = (head: string[], rows: string[], empty: string): string =>
  `<div class="tablewrap"><table class="grid"><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('') || `<tr><td colspan="${head.length}" class="muted">${empty}</td></tr>`}</tbody></table></div>`;

const risk: Page = {
  title: 'Risk', perm: 'risk.view',
  async render(el, c) {
    let days = 7;
    const canShared = c.perms.includes('risk.manage');
    el.innerHTML = `<p class="muted">Signals worth a look, not proof. Nothing here acts on an account: use the player's page for that, and write down why.</p>
      ${period('rDays', days, [1, 7, 30, 90])}<div id="rBody"><p class="muted">Loading…</p></div>
      <section class="block"><h2>Accounts that share a device or connection</h2>
        <p class="muted small">From one-way, salted codes of each signed-in visit's IP address and the browser's random device marker, kept 90 days (the Privacy Policy says so). The address itself is never stored. Families and shared networks (offices, mobile carriers, public Wi-Fi) share connections innocently; a shared device is the stronger signal.</p>
        ${canShared ? `<form id="sForm" class="row wrap"><label for="sUser">Only groups with player id</label><input id="sUser" placeholder="optional" style="max-width:320px"><button class="btn" id="sShow">Show who shares them</button></form>
          <p class="muted small">Each look is written to the audit log.</p><div id="sBody"></div>` : '<p class="muted">Seeing who shares them needs the "risk.manage" permission.</p>'}</section>`;
    const draw = (r: RiskOverview): void => {
      $('#rBody', el).innerHTML = `<div class="cards">
          <div class="card"><span class="muted small">Devices used by 2+ accounts</span><b class="${r.shared.device ? 'neg' : ''}">${r.shared.device}</b><span class="muted small">last 90 days</span></div>
          <div class="card"><span class="muted small">Connections used by 2+ accounts</span><b>${r.shared.ip}</b><span class="muted small">last 90 days</span></div>
          <div class="card"><span class="muted small">Look-alike names</span><b class="${r.names.length ? 'neg' : ''}">${r.names.length}</b><span class="muted small">look like staff or the site</span></div></div>
        <section class="block"><h2>Reward farming</h2><p class="muted small">Took at least ${coins(r.rules.free_min)} free coins (faucet, rewards, events, codes, crates) in ${r.days} day${r.days === 1 ? '' : 's'} and staked less than they took.</p>
          ${table(['Player', 'Free coins', 'Claims', 'Staked', 'Staked per free coin'], r.farming.map(f => `<tr><td>${who(f.id, f.name)}</td><td>${coins(f.free)}</td><td>${f.claims}</td><td>${coins(f.staked)}</td><td>${Number(f.ratio).toFixed(2)}</td></tr>`), 'Nobody.')}</section>
        <section class="block"><h2>Coinflip pairs that keep meeting</h2><p class="muted small">Two players in ${r.rules.pair_min} or more coinflips against each other. A large one-way net can mean coins being passed between accounts.</p>
          ${table(['Players', 'Games', 'Staked', 'Net'], r.pairs.map(p => `<tr><td>${who(p.a, p.a_name)} and ${who(p.b, p.b_name)}</td><td>${p.games}</td><td>${coins(p.staked)}</td>
            <td>${p.net_to_a === 0 ? 'even' : `${coins(Math.abs(p.net_to_a))} to ${esc(p.net_to_a > 0 ? p.a_name : p.b_name)}`}</td></tr>`), 'No pair.')}</section>
        <section class="block"><h2>Unusual returns</h2><p class="muted small">At least ${r.rules.returns_min_bets} bets and ${coins(r.rules.returns_min_staked)} staked, and paid back ${r.rules.returns_min}× or more. Luck happens: the more bets, the less likely it is luck.</p>
          ${table(['Player', 'Bets', 'Staked', 'Paid back', 'Return', 'Games'], r.returns.map(x => `<tr><td>${who(x.id, x.name)}</td><td>${x.bets}</td><td>${coins(x.staked)}</td><td>${coins(x.paid)}</td><td class="neg">${pct(x.return)}</td>
            <td class="small">${x.games.map(g => esc(GAME[g] ?? g)).join(', ')}</td></tr>`), 'Nobody.')}</section>
        <section class="block"><h2>Names that look like staff</h2><p class="muted small">Names that contain a word such as "admin", "support" or "official", or match a staff name once look-alike characters are folded (0 → o, 1 → i, …). Rename from the player's page.</p>
          ${table(['Player', 'Looks like', 'Joined'], r.names.map(n => `<tr><td>${who(n.id, n.name)}</td><td>${esc(n.like)}</td><td class="muted small">${esc(when(n.joined))}</td></tr>`), 'None.')}</section>`;
    };
    const load = async (): Promise<void> => { try { draw(await c.api.riskOverview(days)); } catch (e) { $('#rBody', el).innerHTML = `<p class="err" role="alert">${esc(errorText(e))}</p>`; } };
    $<HTMLSelectElement>('#rDays', el).onchange = () => { days = Number($<HTMLSelectElement>('#rDays', el).value); void load(); };
    const drawShared = (gs: SharedGroup[]): void => {
      $('#sBody', el).innerHTML = gs.length ? gs.map(g => `<div class="block shared-group"><h3>${g.kind === 'device' ? 'Same device' : 'Same connection'} <code class="muted small">${esc(g.label)}</code> · ${g.accounts} accounts <span class="muted small">last seen ${esc(when(g.last_seen))}</span></h3>
          ${table(['Player', 'Joined', 'First seen here', 'Last seen here', 'Visits'], g.players.map(p => `<tr><td>${who(p.id, p.name)}${p.staff ? ' <span class="pill">staff</span>' : ''}</td><td class="muted small">${esc(when(p.joined))}</td>
            <td class="small">${esc(when(p.first_seen))}</td><td class="small">${esc(when(p.last_seen))}</td><td>${p.visits}</td></tr>`), '')}</div>`).join('')
        : '<p class="muted">No device or connection is shared.</p>';
    };
    if (canShared) {
      $<HTMLFormElement>('#sForm', el).onsubmit = async e => {
        e.preventDefault();
        const u = $<HTMLInputElement>('#sUser', el).value.trim();
        try { drawShared(await c.api.riskShared(u || null)); } catch (er) { c.toast(errorText(er), 'error'); }
      };
    }
    await load();
  },
};

const csvCell = (v: unknown): string => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
/** Day-by-day figures, then retention and games, as one CSV file. */
export function analyticsCsv(a: Analytics): string {
  const rows: unknown[][] = [['day', 'active players', 'sign-ups', 'first bets', 'bets', 'staked'], ...a.daily.map(d => [d.day, d.active, d.signups, d.first_bets, d.bets, d.staked]), [],
    ['retention day', 'eligible', 'returned', 'share'], ...a.retention.map(r => [r.day, r.eligible, r.returned, r.share ?? '']), [],
    ['game', 'players', 'bets', 'staked'], ...a.games.map(g => [g.game, g.players, g.bets, g.staked])];
  return rows.map(r => r.map(csvCell).join(',')).join('\n') + '\n';
}

const analytics: Page = {
  title: 'Analytics', perm: 'analytics.view',
  async render(el, c) {
    let days = 30;
    el.innerHTML = `<p class="muted">Built only from what the server already records (bets and coin movements). There is no page-view tracking. Days are in UTC. An active player did something themselves that day (a bet, a claim, a sale); automatic payouts do not count.</p>
      <div class="row wrap">${period('aDays', days, [7, 30, 90])}<button class="btn" id="aCsv" ${c.perms.includes('analytics.export') ? '' : 'disabled title="You do not hold this permission"'}>Download CSV</button></div>
      <div id="aBody"><p class="muted">Loading…</p></div>`;
    const draw = (a: Analytics): void => {
      const t = a.totals, b = a.battles, f = a.coinflips, max = Math.max(1, ...a.daily.map(d => d.active));
      const fill = b.started + b.cancelled > 0 ? b.started / (b.started + b.cancelled) : null;
      $('#aBody', el).innerHTML = `<div class="cards">
          <div class="card"><span class="muted small">Active players, ${a.days} days</span><b>${t.active}</b><span class="muted small">of ${t.players} accounts</span></div>
          <div class="card"><span class="muted small">Sign-ups</span><b>${t.signups}</b><span class="muted small">${t.converted} placed a bet (${pct(t.signups ? t.converted / t.signups : null)})</span></div>
          <div class="card"><span class="muted small">Battles filled</span><b>${pct(fill)}</b><span class="muted small">${b.started} started, ${b.cancelled} cancelled${b.seats ? `; ${pct(b.bot_seats / b.seats)} of seats were bots` : ''}</span></div>
          <div class="card"><span class="muted small">Coinflips</span><b>${f.created}</b><span class="muted small">${f.vs_player} against a player, ${f.vs_bot} against a bot, ${f.cancelled} cancelled</span></div></div>
        <section class="block"><h2>Active players per day</h2><div class="an-bars">${a.daily.map(d => `<div class="an-bar" title="${esc(d.day)}: ${d.active} active, ${d.signups} sign-ups"><i style="height:${Math.round((d.active / max) * 100)}%"></i></div>`).join('')}</div></section>
        <section class="block"><h2>Retention</h2><p class="muted small">Of the players who signed up in the last 90 days, at least N days ago: the share who were active again N or more days after signing up.</p>
          <div class="cards">${a.retention.map(r => `<div class="card"><span class="muted small">Day ${r.day}</span><b>${pct(r.share)}</b><span class="muted small">${r.returned} of ${r.eligible}</span></div>`).join('')}</div></section>
        <div class="two"><section class="block"><h2>Games by players</h2>${table(['Game', 'Players', 'Bets', 'Staked'], a.games.map(g => `<tr><td>${esc(GAME[g.game] ?? g.game)}</td><td>${g.players}</td><td>${g.bets}</td><td>${coins(g.staked)}</td></tr>`), 'No bets in this period.')}</section>
          <section class="block"><h2>Day by day</h2>${table(['Day', 'Active', 'Sign-ups', 'First bets', 'Bets'], [...a.daily].reverse().map(d => `<tr><td class="small">${esc(d.day)}</td><td>${d.active}</td><td>${d.signups}</td><td>${d.first_bets}</td><td>${d.bets}</td></tr>`), '')}</section></div>`;
    };
    const load = async (): Promise<void> => { try { draw(await c.api.analytics(days)); } catch (e) { $('#aBody', el).innerHTML = `<p class="err" role="alert">${esc(errorText(e))}</p>`; } };
    $<HTMLSelectElement>('#aDays', el).onchange = () => { days = Number($<HTMLSelectElement>('#aDays', el).value); void load(); };
    $('#aCsv', el).addEventListener('click', async () => {
      try {
        const a = await c.api.analyticsExport(days), link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([analyticsCsv(a)], { type: 'text/csv' })); link.download = `vaultrush-analytics-${a.days}d.csv`; link.click();
        c.toast('CSV downloaded', 'ok');
      } catch (e) { c.toast(errorText(e), 'error'); }
    });
    await load();
  },
};

export const RISK_PAGES: Record<string, Page> = { risk, analytics };
