// Step G part 1 of the admin plan (migration 0029): the Legal page (the terms version and who accepted which, and an editor for the ten
// legal and information pages with their published versions) and the Privacy requests page (what players asked staff about their data).
import type { LegalOverview, LegalSections, PrivacyQueue } from './api.js';
import { errorText } from './api.js';
import { $, $$, esc, reasonDialog, when } from './dom.js';
import type { Page } from './pages.js';
import { DOCS, LEGAL_ORDER } from '../legal-docs.js';
import { fromMarkup, toMarkup } from '../legal-format.js';

const today = (): string => new Date().toISOString().slice(0, 10);
const block = (b: string | string[]): string => (Array.isArray(b) ? `<ul>${b.map(i => `<li>${esc(i)}</li>`).join('')}</ul>` : `<p>${esc(b)}</p>`);
const preview = (title: string, intro: string, sections: LegalSections): string =>
  `<h2>${esc(title)}</h2><p class="muted">${esc(intro)}</p>${sections.map(([h, bs]) => `<h3>${esc(h)}</h3>${bs.map(block).join('')}`).join('')}`;

const legal: Page = {
  title: 'Legal', perm: 'legal.edit',
  async render(el, c) {
    let o: LegalOverview = await c.api.legal();
    let key: string = 'terms';
    el.innerHTML = `<section class="block"><h2>Terms version</h2><div id="lTerms"></div>
        <form id="lTermsForm" class="row wrap"><label for="lVer">New version</label><input id="lVer" value="${today()}" maxlength="20" style="max-width:160px">
          <label class="check"><input type="checkbox" id="lRe"> Players who accepted an older version must accept again before they can bet</label>
          <button class="btn primary">Publish this version</button></form>
        <p class="muted small">Publish a new version after changing the Terms of Service (and the Privacy Policy if you want players to see the change). New sign-ups always record the version in force. With the box ticked, the game site asks everyone else after they sign in, and their bets are refused until they accept (they can still cash out and leave games).</p></section>
      <section class="block"><h2>Pages</h2>
        <div class="row wrap"><label for="lKey">Page</label><select id="lKey" style="max-width:260px">${LEGAL_ORDER.map(k => `<option value="${k}">${esc(DOCS[k]!.title)}</option>`).join('')}</select><span id="lSource" class="muted small"></span></div>
        <div class="legal-edit"><div>
          <label for="lTitle">Title</label><input id="lTitle" maxlength="120">
          <label for="lIntro">Introduction</label><textarea id="lIntro" rows="2" maxlength="1000"></textarea>
          <label for="lBody">Text</label><textarea id="lBody" rows="22" spellcheck="true"></textarea>
          <p class="muted small">"## 1. Heading" starts a section; a blank line ends a paragraph; lines starting with "- " make a list. "{terms_version}" shows the terms version in force. Company details from the code are written into the text when you edit it.</p>
          <div class="dlg-err" id="lErr" role="alert"></div>
          <div class="row wrap"><button class="btn primary" id="lPublish">Publish this text</button><button class="btn ghost" id="lBuiltin">Load the built-in text</button><button class="btn ghost" id="lBack" hidden>Go back to the built-in text</button></div>
        </div><div><span class="muted small">Preview</span><div class="legal-preview" id="lPrev"></div></div></div>
        <h3>Published versions of this page</h3><div class="tablewrap"><table class="grid"><thead><tr><th>Version</th><th>When</th><th>By</th><th>Note</th><th></th></tr></thead><tbody id="lHist"></tbody></table></div></section>`;

    const drawTerms = (): void => {
      $('#lTerms', el).innerHTML = `<p>In force: <b>${esc(o.terms.version)}</b> ${o.terms.reaccept ? '<span class="pill warn">must be accepted again</span>' : ''} <span class="muted small">since ${esc(when(o.terms.updated_at))}${o.terms.updated_by ? ` by ${esc(o.terms.updated_by)}` : ''}</span></p>
        <div class="tablewrap"><table class="grid"><thead><tr><th>Accepted version</th><th>Players (open accounts)</th></tr></thead><tbody>${o.accepted.map(a => `<tr><td>${a.version ? esc(a.version) : '<span class="muted">none</span>'}${a.version === o.terms.version ? ' <span class="pill done">current</span>' : ''}</td><td>${a.players}</td></tr>`).join('') || '<tr><td colspan="2" class="muted">No players yet.</td></tr>'}</tbody></table></div>`;
      $<HTMLInputElement>('#lRe', el).checked = o.terms.reaccept;
    };
    const fields = (title: string, intro: string, sections: LegalSections): void => {
      $<HTMLInputElement>('#lTitle', el).value = title; $<HTMLTextAreaElement>('#lIntro', el).value = intro; $<HTMLTextAreaElement>('#lBody', el).value = toMarkup(sections);
      drawPreview();
    };
    const drawPreview = (): LegalSections | null => {
      const parsed = fromMarkup($<HTMLTextAreaElement>('#lBody', el).value);
      if ('error' in parsed) { $('#lErr', el).textContent = parsed.error; return null; }
      $('#lErr', el).textContent = '';
      $('#lPrev', el).innerHTML = preview($<HTMLInputElement>('#lTitle', el).value, $<HTMLTextAreaElement>('#lIntro', el).value, parsed.sections);
      return parsed.sections;
    };
    const builtin = (): void => { const d = DOCS[key]!; fields(d.title, d.intro, d.sections as LegalSections); };
    const live = (): number | null => { const h = o.docs[key]?.[0]; return h && !h.builtin ? h.version : null; };
    const loadVersion = async (v: number): Promise<void> => {
      try { const d = await c.api.legalDoc(key, v); if (d.sections) fields(d.title ?? '', d.intro ?? '', d.sections); } catch (e) { c.toast(errorText(e), 'error'); }
    };
    const drawPage = async (): Promise<void> => {
      const hist = o.docs[key] ?? [], v = live();
      $('#lSource', el).textContent = v ? `The game site shows published version ${v}.` : 'The game site shows the built-in text.';
      $<HTMLButtonElement>('#lBack', el).hidden = !v;
      $('#lHist', el).innerHTML = hist.map(h => `<tr><td>${h.version}${h.version === v ? ' <span class="pill done">live</span>' : ''}</td><td class="small">${esc(when(h.at))}</td><td>${esc(h.by ?? '')}</td>
        <td>${h.builtin ? '<i>back to the built-in text</i> · ' : ''}${esc(h.note)}</td><td>${h.builtin ? '' : `<button class="btn ghost small" data-load="${h.version}">Load into the editor</button>`}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Never published: the built-in text is shown.</td></tr>';
      $$<HTMLButtonElement>('[data-load]', el).forEach(b => { b.onclick = () => void loadVersion(Number(b.dataset['load'])); });
      if (v) await loadVersion(v); else builtin();
    };

    drawTerms();
    await drawPage();
    $<HTMLFormElement>('#lTermsForm', el).onsubmit = async e => {
      e.preventDefault();
      const v = $<HTMLInputElement>('#lVer', el).value.trim(), re = $<HTMLInputElement>('#lRe', el).checked;
      const reason = await reasonDialog(`Publish terms version ${v}?`, re ? 'Players who accepted an older version will have to accept this one before they can bet again.' : 'Nobody will be asked to accept it again; new sign-ups record it.', 'Publish');
      if (!reason) return;
      try { o = { ...o, terms: await c.api.termsSet(v, re, reason) }; o = await c.api.legal(); drawTerms(); c.toast('Terms version published', 'ok'); } catch (er) { c.toast(errorText(er), 'error'); }
    };
    $<HTMLSelectElement>('#lKey', el).onchange = () => { key = $<HTMLSelectElement>('#lKey', el).value; void drawPage(); };
    for (const id of ['#lBody', '#lTitle', '#lIntro']) $(id, el).addEventListener('input', () => void drawPreview());
    $('#lBuiltin', el).onclick = () => builtin();
    $('#lPublish', el).onclick = async () => {
      const sections = drawPreview();
      if (!sections) return;
      const note = await reasonDialog(`Publish a new text for "${DOCS[key]!.title}"?`, 'The game site shows it from the next page load. Earlier versions are kept.', 'Publish');
      if (!note) return;
      try {
        const r = await c.api.legalPublish(key, $<HTMLInputElement>('#lTitle', el).value.trim(), $<HTMLTextAreaElement>('#lIntro', el).value.trim(), sections, note);
        o = await c.api.legal(); await drawPage(); c.toast(`Version ${r.version} published`, 'ok');
      } catch (er) { c.toast(errorText(er), 'error'); }
    };
    $('#lBack', el).onclick = async () => {
      const note = await reasonDialog(`Show the built-in text of "${DOCS[key]!.title}" again?`, 'The published versions stay in the list and can be loaded again.', 'Go back');
      if (!note) return;
      try { await c.api.legalPublish(key, null, null, null, note); o = await c.api.legal(); await drawPage(); c.toast('The built-in text is shown again', 'ok'); } catch (er) { c.toast(errorText(er), 'error'); }
    };
  },
};

const KIND: Record<string, string> = { access: 'A copy of their data, or questions about it', correction: 'Correct something', erasure: 'Help deleting their data',
  restriction: 'Restrict a use', objection: 'Object to a use', other: 'Something else' };
const STATUS: Record<string, string> = { pending: 'waiting', done: 'answered', declined: 'declined', withdrawn: 'withdrawn' };

const privacy: Page = {
  title: 'Privacy requests', perm: 'privacy.requests',
  async render(el, c) {
    let status = 'pending';
    el.innerHTML = `<p class="muted">What players asked staff about their data from Account > Cloud Account. Downloading and deleting are self-service there; a deletion request usually means closing the account from the player's page. Your answer is shown to the player and written to the audit log. Answer within one month.</p>
      <div class="row wrap"><label for="qStatus">Show</label><select id="qStatus" style="max-width:180px"><option value="pending">Waiting</option><option value="">All</option><option value="done">Answered</option><option value="declined">Declined</option><option value="withdrawn">Withdrawn</option></select><span id="qCounts" class="muted small"></span></div>
      <div id="qRows"><p class="muted">Loading…</p></div>`;
    const draw = (q: PrivacyQueue): void => {
      $('#qCounts', el).textContent = `${q.counts.pending} waiting · ${q.counts.done} answered · ${q.counts.declined} declined · ${q.counts.withdrawn} withdrawn`;
      $('#qRows', el).innerHTML = q.rows.map(r => `<div class="block pr-row" data-q="${r.id}"><h3><a href="#/players?id=${esc(r.user_id)}">${esc(r.name)}</a>${r.closed ? ' <span class="pill">account closed</span>' : ''} · ${esc(KIND[r.kind] ?? r.kind)}
          <span class="pill ${r.status === 'pending' ? 'warn' : r.status === 'done' ? 'done' : ''}">${esc(STATUS[r.status] ?? r.status)}</span></h3>
        <p class="muted small">Asked ${esc(when(r.at))}${r.handled_at ? ` · closed ${esc(when(r.handled_at))}${r.by ? ` by ${esc(r.by)}` : ''}` : ''}</p>
        ${r.note ? `<p>${esc(r.note)}</p>` : '<p class="muted">No details given.</p>'}
        ${r.response ? `<p><b>Answer:</b> ${esc(r.response)}</p>` : ''}
        ${r.status === 'pending' ? `<label for="qA${r.id}">Answer to the player</label><textarea id="qA${r.id}" rows="2" maxlength="1000"></textarea>
          <div class="row"><button class="btn primary" data-done="${r.id}">Mark answered</button><button class="btn ghost" data-decline="${r.id}">Decline</button></div>` : ''}</div>`).join('') || '<p class="muted">Nothing here.</p>';
      const decide = async (id: number, s: 'done' | 'declined'): Promise<void> => {
        const answer = $<HTMLTextAreaElement>(`#qA${id}`, el).value.trim();
        if (answer.length < 3) { c.toast('Write the answer the player will see.', 'error'); return; }
        try { await c.api.privacyDecide(id, s, answer); c.toast(s === 'done' ? 'Answered' : 'Declined', 'ok'); await load(); } catch (e) { c.toast(errorText(e), 'error'); }
      };
      $$<HTMLButtonElement>('[data-done]', el).forEach(b => { b.onclick = () => void decide(Number(b.dataset['done']), 'done'); });
      $$<HTMLButtonElement>('[data-decline]', el).forEach(b => { b.onclick = () => void decide(Number(b.dataset['decline']), 'declined'); });
    };
    const load = async (): Promise<void> => { try { draw(await c.api.privacyRequests(status)); } catch (e) { $('#qRows', el).innerHTML = `<p class="err" role="alert">${esc(errorText(e))}</p>`; } };
    $<HTMLSelectElement>('#qStatus', el).onchange = () => { status = $<HTMLSelectElement>('#qStatus', el).value; void load(); };
    await load();
  },
};

export const LEGAL_PAGES: Record<string, Page> = { legal, privacy };
