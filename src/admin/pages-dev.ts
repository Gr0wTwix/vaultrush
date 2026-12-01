// Step G part 3 of the admin plan (migration 0031): Developer tools. Everything needs dev.tools (the Owner by default). Nothing here lets
// staff act as a player or skip a rule on the live site: "view as player" only reads (and is audited), the calculator and simulator only
// compute, and moving a round forward works only when the database is marked as a test project (which only the SQL editor can do).
import type { DevInfo, FeatureFlag, SimResult, ViewAs } from './api.js';
import { errorText } from './api.js';
import { $, $$, coins, esc, reasonDialog, when } from './dom.js';
import type { Page } from './pages.js';

const AUDIENCE: Record<string, string> = { nobody: 'nobody (off)', staff: 'staff only', listed: 'named players', everyone: 'everyone' };
const pct = (x: number): string => `${(x * 100).toFixed(2)}%`;
const kv = (o: Record<string, unknown> | null): string => (o ? Object.entries(o).filter(([, v]) => v !== null && v !== '' && !(Array.isArray(v) && !v.length))
  .map(([k, v]) => `<tr><td class="muted small">${esc(k.replace(/_/g, ' '))}</td><td>${esc(typeof v === 'object' ? JSON.stringify(v) : String(v))}</td></tr>`).join('') : '');

function viewAsHtml(v: ViewAs): string {
  const p = v.player;
  return `<div class="cards">
      <div class="card"><span class="muted small">Player</span><b><a href="#/players?id=${esc(p.id)}">${esc(p.name)}</a></b><span class="muted small">level ${p.level} · joined ${esc(when(p.joined))}${p.closed ? ' · <b class="neg">closed</b>' : ''}${p.staff_role ? ` · staff (${esc(p.staff_role)})` : ''}</span></div>
      <div class="card"><span class="muted small">Balance</span><b>${coins(v.wallet?.balance ?? 0)}</b><span class="muted small">wagered ${coins(v.wallet?.wagered ?? 0)} · won ${coins(v.wallet?.won ?? 0)}</span></div>
      <div class="card"><span class="muted small">Items</span><b>${v.items.count}</b><span class="muted small">worth ${coins(v.items.value)}</span></div>
      <div class="card"><span class="muted small">Terms</span><b>${esc(p.terms_version ?? 'none')}</b><span class="muted small">${p.must_accept ? '<b class="neg">must accept ' + esc(p.terms_current) + '</b>' : 'up to date'}</span></div></div>
    <div class="two"><section class="block"><h3>Limits and verification</h3><table class="grid"><tbody>${kv(v.controls) || '<tr><td class="muted">None set.</td></tr>'}</tbody></table>
        ${v.pending_limits.length ? `<p class="small">Waiting to apply: ${v.pending_limits.map(l => `${esc(l.key)} → ${l.value === null ? 'none' : coins(l.value)} at ${esc(when(l.effective_at))}`).join('; ')}</p>` : ''}
        <h3>Account flags</h3><p>${v.flags.map(f => `<span class="pill warn">${esc(f.kind)}${f.until ? ` until ${esc(when(f.until))}` : ''}</span>`).join(' ') || '<span class="muted">None.</span>'}</p>
        <h3>Feature flags on for them</h3><p>${v.feature_flags.map(k => `<code>${esc(k)}</code>`).join(' ') || '<span class="muted">None.</span>'}</p>
        <h3>Open games</h3><p>${v.open_games.battles} battle lobb${v.open_games.battles === 1 ? 'y' : 'ies'}, ${v.open_games.coinflips} coinflip${v.open_games.coinflips === 1 ? '' : 's'}, ${v.open_games.mines} Mines game${v.open_games.mines === 1 ? '' : 's'}</p></section>
      <section class="block"><h3>Rewards</h3><table class="grid"><tbody>${kv(v.rewards) || '<tr><td class="muted">Nothing yet.</td></tr>'}</tbody></table>
        <h3>Seeds (fingerprints only)</h3><table class="grid"><tbody>${v.seeds.map(s => `<tr><td>${esc(s.status)}</td><td><code class="small">${esc(s.server_hash.slice(0, 16))}…</code></td><td class="small">client ${esc(s.client_seed)} · nonce ${s.nonce}</td></tr>`).join('')}</tbody></table>
        <h3>Best items</h3><table class="grid"><tbody>${v.items.best.map(i => `<tr><td>${esc(i.name)}</td><td>${coins(i.value)}</td></tr>`).join('') || '<tr><td class="muted">No items.</td></tr>'}</tbody></table></section></div>
    <section class="block"><h3>Last bets</h3><table class="grid"><tbody>${v.bets.map(b => `<tr><td>${esc(b.game)}</td><td>${coins(b.amount)}</td><td class="${b.payout > b.amount ? 'pos' : ''}">${coins(b.payout)}</td><td class="small">${esc(when(b.at))}</td></tr>`).join('') || '<tr><td class="muted">No bets.</td></tr>'}</tbody></table></section>`;
}

const dev: Page = {
  title: 'Developer tools', perm: 'dev.tools',
  async render(el, c) {
    const info: DevInfo = await c.api.devInfo();
    let flags: FeatureFlag[] = await c.api.flags();
    const test = info.environment === 'test';
    const caseOpts = info.cases.map(k => `<option value="${esc(k.id)}">${esc(k.name)} (${coins(k.price)})</option>`).join('');
    el.innerHTML = `<p>${test ? '<span class="pill warn">test project</span>' : '<span class="pill done">production</span>'} <span class="muted small">Nothing here changes a balance or lets you act as a player. ${test ? 'Moving rounds forward is allowed in this test project.' : 'Tools that would bend a game work only in a test project; only the SQL editor can mark a project as one.'}</span></p>
      <section class="block"><h2>View as player (read-only)</h2>
        <form id="vForm" class="row wrap"><label for="vId">Player id</label><input id="vId" placeholder="Copy it from the player's page" style="max-width:360px"><button class="btn primary">Show</button></form>
        <p class="muted small">What the account holds and the site shows them: never their login, never an unrevealed seed. Each look is written to the audit log.</p><div id="vBody"></div></section>
      <section class="block"><h2>Feature flags</h2><p class="muted small">Switch a piece of the game site on for nobody, staff, named players or everyone. In the code: <code>flag('name')</code> from <code>src/flags.ts</code>. Players pick up a change on their next page load or sign-in.</p>
        <div id="fList"></div>
        <form id="fForm" class="row wrap"><label for="fKey">Name</label><input id="fKey" placeholder="new_lobby" maxlength="40" style="max-width:180px">
          <label for="fAud">On for</label><select id="fAud" style="max-width:170px">${Object.entries(AUDIENCE).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select>
          <label for="fPlayers">Players (names, comma-separated)</label><input id="fPlayers" style="max-width:260px">
          <label for="fDesc">What it does</label><input id="fDesc" maxlength="300" style="max-width:320px"><button class="btn primary">Save flag</button></form></section>
      <section class="block"><h2>Seed calculator</h2><p class="muted small">What a seed gives, with the database's own formulas. Crash, Double and Coinflip use the round's seed and id; Cases and Plinko use a player's server seed, client seed and nonce (after the seed is revealed).</p>
        <form id="cForm" class="row wrap"><label for="cGame">Game</label><select id="cGame" style="max-width:130px"><option>crash</option><option>double</option><option>coinflip</option><option>cases</option><option>plinko</option></select>
          <label for="cSeed">Server seed</label><input id="cSeed" style="max-width:300px"><label for="cId">Round id</label><input id="cId" type="number" style="max-width:110px">
          <label for="cClient">Client seed</label><input id="cClient" style="max-width:160px"><label for="cNonce">Nonce</label><input id="cNonce" type="number" min="0" style="max-width:90px">
          <label for="cCase">Case</label><select id="cCase" style="max-width:220px">${caseOpts}</select><button class="btn primary">Calculate</button></form><pre id="cOut" class="small"></pre></section>
      <section class="block"><h2>Game simulator</h2><p class="muted small">Plays many rounds with fresh random seeds through the database's formulas (no coins move) and compares what came back with the maths. The two should be within about two standard errors.</p>
        <form id="sForm" class="row wrap"><label for="sGame">Game</label><select id="sGame" style="max-width:130px"><option>crash</option><option>double</option><option>plinko</option><option>cases</option></select>
          <label for="sN">Rounds</label><input id="sN" type="number" value="5000" min="10" max="20000" style="max-width:100px">
          <label for="sTarget">Crash cash-out</label><input id="sTarget" type="number" value="2" step="0.01" style="max-width:90px">
          <label for="sLane">Double lane</label><select id="sLane" style="max-width:110px"><option>gray</option><option>purple</option><option>green</option><option>bait</option></select>
          <label for="sRisk">Plinko</label><select id="sRisk" style="max-width:110px"><option>low</option><option selected>normal</option><option>high</option></select>
          <label for="sCase">Case</label><select id="sCase" style="max-width:220px">${caseOpts}</select><button class="btn primary" id="sRun">Run</button></form><div id="sOut"></div></section>
      <section class="block"><h2>Move a round forward</h2><p class="muted small">Skips the current Crash or Double round ahead in time, for testing. ${test ? '' : '<b>Off: this is the live database.</b>'}</p>
        <form id="tForm" class="row wrap"><label for="tGame">Game</label><select id="tGame" style="max-width:120px"><option>crash</option><option>double</option></select>
          <label for="tSec">Seconds</label><input id="tSec" type="number" value="30" min="1" max="600" style="max-width:90px"><button class="btn" ${test ? '' : 'disabled'}>Skip ahead</button></form></section>
      <section class="block"><h2>Test accounts</h2><p class="muted small">Make them by signing up on the game site (an e-mail address you control, or a second Steam or Google account). The database deliberately holds no key that could create logins. Tag them on the player's page so they are easy to find.</p></section>`;

    const drawFlags = (): void => {
      $('#fList', el).innerHTML = `<div class="tablewrap"><table class="grid"><thead><tr><th>Flag</th><th>On for</th><th>What it does</th><th>Changed</th><th></th></tr></thead><tbody>${flags.map(f => `<tr><td><code>${esc(f.key)}</code></td>
        <td>${esc(AUDIENCE[f.audience] ?? f.audience)}${f.audience === 'listed' ? `: ${esc(f.players.map(p => p.name).join(', ') || 'nobody')}` : ''}</td><td>${esc(f.description)}</td>
        <td class="small">${esc(when(f.updated_at))}${f.updated_by ? ` · ${esc(f.updated_by)}` : ''}</td><td><button class="btn ghost small" data-edit="${esc(f.key)}">Edit</button> <button class="btn ghost small" data-del="${esc(f.key)}">Delete</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">No flags.</td></tr>'}</tbody></table></div>`;
      $$<HTMLButtonElement>('[data-edit]', el).forEach(b => { b.onclick = () => {
        const f = flags.find(x => x.key === b.dataset['edit']); if (!f) return;
        $<HTMLInputElement>('#fKey', el).value = f.key; $<HTMLSelectElement>('#fAud', el).value = f.audience;
        $<HTMLInputElement>('#fPlayers', el).value = f.players.map(p => p.name).join(', '); $<HTMLInputElement>('#fDesc', el).value = f.description;
      }; });
      $$<HTMLButtonElement>('[data-del]', el).forEach(b => { b.onclick = async () => {
        const reason = await reasonDialog(`Delete the flag "${b.dataset['del']}"?`, 'Any code that asks for it will see it as off.', 'Delete');
        if (!reason) return;
        try { flags = await c.api.flagDelete(b.dataset['del'] as string, reason); drawFlags(); c.toast('Flag deleted', 'ok'); } catch (e) { c.toast(errorText(e), 'error'); }
      }; });
    };
    drawFlags();

    $<HTMLFormElement>('#vForm', el).onsubmit = async e => {
      e.preventDefault();
      try { $('#vBody', el).innerHTML = viewAsHtml(await c.api.viewAs($<HTMLInputElement>('#vId', el).value.trim())); } catch (er) { c.toast(errorText(er), 'error'); }
    };
    $<HTMLFormElement>('#fForm', el).onsubmit = async e => {
      e.preventDefault();
      const key = $<HTMLInputElement>('#fKey', el).value.trim(), aud = $<HTMLSelectElement>('#fAud', el).value;
      const players = $<HTMLInputElement>('#fPlayers', el).value.split(',').map(s => s.trim()).filter(Boolean);
      const reason = await reasonDialog(`Save the flag "${key}"?`, `It will be on for ${AUDIENCE[aud]}.`, 'Save');
      if (!reason) return;
      try { flags = await c.api.flagSave(key, $<HTMLInputElement>('#fDesc', el).value, aud, aud === 'listed' ? players : [], reason); drawFlags(); c.toast('Flag saved', 'ok'); } catch (er) { c.toast(errorText(er), 'error'); }
    };
    $<HTMLFormElement>('#cForm', el).onsubmit = async e => {
      e.preventDefault();
      const game = $<HTMLSelectElement>('#cGame', el).value, num = (id: string): number | null => { const v = $<HTMLInputElement>(id, el).value; return v === '' ? null : Number(v); };
      const params = game === 'cases' ? { case: $<HTMLSelectElement>('#cCase', el).value } : game === 'plinko' ? { rows: 12, risk: 'normal' } : {};
      try { $('#cOut', el).textContent = JSON.stringify(await c.api.devCalc(game, $<HTMLInputElement>('#cSeed', el).value.trim(), num('#cId'), $<HTMLInputElement>('#cClient', el).value.trim() || null, num('#cNonce'), params), null, 2); }
      catch (er) { c.toast(errorText(er), 'error'); }
    };
    $<HTMLFormElement>('#sForm', el).onsubmit = async e => {
      e.preventDefault();
      const game = $<HTMLSelectElement>('#sGame', el).value;
      const params: Record<string, unknown> = game === 'crash' ? { target: Number($<HTMLInputElement>('#sTarget', el).value) } : game === 'double' ? { lane: $<HTMLSelectElement>('#sLane', el).value }
        : game === 'plinko' ? { rows: 12, risk: $<HTMLSelectElement>('#sRisk', el).value } : { case: $<HTMLSelectElement>('#sCase', el).value };
      const b = $<HTMLButtonElement>('#sRun', el); b.disabled = true; b.textContent = 'Running…';
      try {
        const r: SimResult = await c.api.devSimulate(game, Number($<HTMLInputElement>('#sN', el).value), params);
        const off = r.std_error > 0 ? Math.abs(r.return - r.expected) / r.std_error : 0;
        $('#sOut', el).innerHTML = `<div class="cards"><div class="card"><span class="muted small">Came back per coin (${r.n.toLocaleString('en-US')} rounds)</span><b>${pct(r.return)}</b><span class="muted small">± ${pct(r.std_error)} standard error</span></div>
          <div class="card"><span class="muted small">The maths says</span><b>${pct(r.expected)}</b><span class="${off > 3 ? 'neg' : 'muted'} small">${off.toFixed(1)} standard errors apart${off > 3 ? ': run it again; if it stays far, look closer' : ''}</span></div>
          <div class="card"><span class="muted small">Paid something</span><b>${pct(r.hit_rate)}</b><span class="muted small">best: ${r.best}× the stake</span></div></div>`;
      } catch (er) { c.toast(errorText(er), 'error'); }
      finally { b.disabled = false; b.textContent = 'Run'; }
    };
    $<HTMLFormElement>('#tForm', el).onsubmit = async e => {
      e.preventDefault();
      try { const r = await c.api.roundSkip($<HTMLSelectElement>('#tGame', el).value, Number($<HTMLInputElement>('#tSec', el).value)); c.toast(`Round ${r.id} is now ${r.status}`, 'ok'); } catch (er) { c.toast(errorText(er), 'error'); }
    };
  },
};

export const DEV_PAGES: Record<string, Page> = { dev };
