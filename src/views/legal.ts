// The legal and information pages. The texts are in src/legal-docs.ts (or published from the admin site, see src/legal-sync.ts).
import { TERMS_VERSION } from '../signup.js';
import { COMPANY } from '../company.js';
import { DOCS, LEGAL_ORDER, type Block } from '../legal-docs.js';
import { LEGAL_META } from '../legal-sync.js';
import { esc } from '../ui.js';

export { DOCS, LEGAL_ORDER };
const C = COMPANY;
const fill = (s: string): string => s.split('{terms_version}').join(TERMS_VERSION);
const block = (b: Block): string => (Array.isArray(b) ? `<ul>${b.map(i => `<li>${esc(fill(i))}</li>`).join('')}</ul>` : `<p>${esc(fill(b))}</p>`);

export function render(el: HTMLElement, kind: string = 'terms'): void {
  const d = DOCS[kind] ?? DOCS['terms']!;
  const slug = DOCS[kind] ? kind : 'terms';
  el.innerHTML = `<div class="page-head"><h1>${esc(fill(d.title))}</h1><p class="muted">${esc(fill(d.intro))}</p>
      ${d.legal ? `<p class="muted small">Version ${TERMS_VERSION} · last updated ${esc(LEGAL_META[slug] ? LEGAL_META[slug]!.published_at.slice(0, 10) : C.updated)} · ${esc(C.name)} (fictional)</p>` : ''}</div>
    <div class="legal-wrap">
      <nav class="legal-nav panel" aria-label="Legal and information pages">${LEGAL_ORDER.map(k => `<a href="#/${k}" ${k === slug ? 'aria-current="page" class="on"' : ''}>${esc(DOCS[k]!.title.replace(/ \(sandbox\)/, ''))}</a>`).join('')}<a href="#/responsible">Responsible play</a><a href="#/fair">Provably fair</a></nav>
      <div class="panel legal">${d.sections.map(([h, bs]) => `<h2>${esc(fill(h))}</h2>${bs.map(block).join('')}`).join('')}
        <p class="muted small">${C.demo ? 'The company details above are fictional placeholders. ' : ''}This is a plain-language demonstration text, not legal advice. Have a lawyer review it before offering any real service.</p></div>
    </div>`;
}
export const renderDoc = (el: HTMLElement, kind?: string): void => render(el, kind);
export const renderTerms = (el: HTMLElement): void => render(el, 'terms');
export const renderPrivacy = (el: HTMLElement): void => render(el, 'privacy');
