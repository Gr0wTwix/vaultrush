// Step G part 2 of the admin plan (migration 0030): the System page. What the database looks like (migrations, size, tables, rounds,
// alerts), a stored health check, and the error reports the game site sends (no account, no IP). Backups, Edge Function logs and
// deployments live in the Supabase and Vercel dashboards; this page says where.
import type { HealthResult, SystemInfo } from './api.js';
import { errorText } from './api.js';
import { $, esc, reasonDialog, when } from './dom.js';
import type { Page } from './pages.js';

const LEVEL: Record<string, string> = { ok: '<span class="pill done">ok</span>', warn: '<span class="pill warn">look</span>', fail: '<span class="pill bad">problem</span>' };
export function bytes(n: number): string {
  const u = ['B', 'KB', 'MB', 'GB'];
  let v = Number(n) || 0, i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i ? 1 : 0)} ${u[i]}`;
}
const ago = (iso: string, now: string): string => {
  const s = Math.max(0, Math.round((Date.parse(now) - Date.parse(iso)) / 1000));
  return s < 90 ? `${s} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
};
const results = (rs: HealthResult[]): string =>
  `<div class="tablewrap"><table class="grid"><tbody>${rs.map(r => `<tr><td>${LEVEL[r.level] ?? esc(r.level)}</td><td><b>${esc(r.label)}</b><br><span class="muted small">${esc(r.detail)}</span></td></tr>`).join('')}</tbody></table></div>`;

const system: Page = {
  title: 'System', perm: 'system.view',
  async render(el, c) {
    el.innerHTML = '<div id="sysBody"><p class="muted">Loading…</p></div>';
    const draw = (s: SystemInfo): void => {
      const missing = s.migrations.filter(m => !m.ok);
      $('#sysBody', el).innerHTML = `<div class="cards">
          <div class="card"><span class="muted small">Database size</span><b>${bytes(s.db_bytes)}</b><span class="muted small">PostgreSQL ${esc(s.postgres)}</span></div>
          <div class="card"><span class="muted small">Connections</span><b>${s.connections}</b><span class="muted small">${s.realtime === null ? 'live subscriptions not readable here' : `${s.realtime} live subscription${s.realtime === 1 ? '' : 's'}`}</span></div>
          <div class="card"><span class="muted small">Migrations</span><b class="${missing.length ? 'neg' : 'pos'}">${s.migrations.length - missing.length} of ${s.migrations.length}</b><span class="muted small">${missing.length ? `missing: ${esc(missing.map(m => m.name).join(', '))}` : 'all present'}</span></div>
          <div class="card"><span class="muted small">Page errors</span><b class="${s.errors.day ? 'neg' : ''}">${s.errors.day}</b><span class="muted small">last day; ${s.errors.week} in 7 days</span></div></div>
        <section class="block"><h2>Health check</h2>
          <div class="row wrap"><button class="btn primary" id="sysCheck" ${s.can_manage ? '' : 'disabled title="You do not hold this permission"'}>Run the health check</button><span class="muted small">Checks every migration, every balance against its ledger, lobbies waiting over 2 hours, operator alerts and the error rate. (Crash and Double rounds only move on while someone has the game open, so an idle round is normal.) Each run is kept.</span></div>
          <div id="sysResult">${s.checks[0] ? `<p class="muted small">Last run ${esc(when(s.checks[0].at))}${s.checks[0].by ? ` by ${esc(s.checks[0].by)}` : ''}</p>${results(s.checks[0].results)}` : '<p class="muted">Not run yet.</p>'}</div>
          ${s.checks.length > 1 ? `<details><summary>Earlier runs</summary><ul class="plain">${s.checks.slice(1).map(k => `<li>${esc(when(k.at))} · ${esc(k.by ?? '')} · ${k.ok ? 'passed' : '<b class="neg">problems</b>'}</li>`).join('')}</ul></details>` : ''}</section>
        <section class="block"><h2>Errors from the game site (7 days)</h2>
          <p class="muted small">Sent by players' browsers: the message (e-mail addresses and ids removed), our script file and line, the page section and the browser family. No account and no IP address. Kept 30 days.</p>
          <div class="tablewrap"><table class="grid"><thead><tr><th>Message</th><th>Where</th><th>Times</th><th>Last</th></tr></thead><tbody>${s.errors.top.map(e => `<tr><td><code>${esc(e.message)}</code></td>
            <td class="small">${esc(e.source ?? '')}${e.routes.length ? `<br><span class="muted">${esc(e.routes.join(', '))}</span>` : ''}</td><td>${e.count}${e.signed_in ? ` <span class="muted small">(${e.signed_in} signed in)</span>` : ''}</td><td class="small">${esc(ago(e.last, s.now))}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No errors reported.</td></tr>'}</tbody></table></div>
          ${s.can_manage && s.errors.week ? '<p><button class="btn ghost" id="sysClear">Clear the error reports</button></p>' : ''}</section>
        <div class="two"><section class="block"><h2>Live rounds</h2><div class="tablewrap"><table class="grid"><tbody>${s.rounds.map(r => `<tr><td>${esc(r.game)}</td><td>round ${r.id}</td><td>${esc(r.status)}</td><td class="small">${esc(ago(r.at, s.now))}</td></tr>`).join('') || '<tr><td class="muted">No rounds yet.</td></tr>'}</tbody></table></div>
            <p class="muted small">Rounds move on while someone has the game open; a quiet site has old rounds.</p>
            <h2>Operator alerts</h2><p>${s.alerts ? `${s.alerts.enabled ? '<span class="pill done">on</span>' : '<span class="pill warn">off</span>'} ${s.alerts.webhook_set ? 'address set' : 'no address'} · ${esc((s.alerts.events ?? []).join(', '))}` : '<span class="muted">Not set up.</span>'}</p>
            <h2>Elsewhere</h2><ul class="plain small"><li><b>Backups</b> and <b>Edge Function logs</b>: the Supabase dashboard (Database &gt; Backups, Edge Functions &gt; Logs).</li><li><b>Deployments</b>: the Vercel dashboard of each site.</li><li><b>Migrations</b>: run by the owner in the SQL editor, in order; the list on the right says which ones this database has.</li></ul></section>
          <section class="block"><h2>Migrations</h2><div class="tablewrap"><table class="grid"><tbody>${s.migrations.map(m => `<tr><td><code>${esc(m.name)}</code></td><td>${m.ok ? '<span class="pill done">present</span>' : '<span class="pill bad">missing</span>'}</td></tr>`).join('')}</tbody></table></div>
            <h2>Biggest tables</h2><div class="tablewrap"><table class="grid"><thead><tr><th>Table</th><th>Rows</th><th>Size</th></tr></thead><tbody>${s.tables.slice(0, 20).map(t => `<tr><td><code>${esc(t.name)}</code></td><td>${Number(t.rows).toLocaleString('en-US')}</td><td>${bytes(t.bytes)}</td></tr>`).join('')}</tbody></table></div></section></div>`;
      $('#sysCheck', el).addEventListener('click', async () => {
        const b = $<HTMLButtonElement>('#sysCheck', el); b.disabled = true; b.textContent = 'Checking…';
        try { const r = await c.api.healthCheck(); c.toast(r.ok ? 'Health check passed' : 'Problems found', r.ok ? 'ok' : 'error'); await load(); }
        catch (e) { c.toast(errorText(e), 'error'); b.disabled = false; b.textContent = 'Run the health check'; }
      });
      el.querySelector('#sysClear')?.addEventListener('click', async () => {
        const reason = await reasonDialog('Clear all error reports?', 'They are deleted for good. Do it after fixing what they show.', 'Clear');
        if (!reason) return;
        try { const r = await c.api.errorsClear(reason); c.toast(`${r.removed} report(s) removed`, 'ok'); await load(); } catch (e) { c.toast(errorText(e), 'error'); }
      });
    };
    const load = async (): Promise<void> => { try { draw(await c.api.system()); } catch (e) { $('#sysBody', el).innerHTML = `<p class="err" role="alert">${esc(errorText(e))}</p>`; } };
    await load();
  },
};

export const SYSTEM_PAGES: Record<string, Page> = { system };
