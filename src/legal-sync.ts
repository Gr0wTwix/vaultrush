// Legal pages and the terms version from the admin site (admin step G part 1, migration 0029). At start-up the site loads the terms version in
// force and any page text staff published; pages without one keep the built-in text (src/legal-docs.ts). After sign-in, a player who accepted
// an older version is asked to accept the new one when staff require it (the database refuses their stakes until then). Without a backend,
// or before 0029, nothing changes.
import { backendEnabled, call, explain, signOut } from './backend.js';
import { fromBoot } from './boot.js';
import { DOCS, type Block } from './legal-docs.js';
import { TERMS_VERSION, setTermsVersion } from './signup.js';
import { esc, modal, toast } from './ui.js';

interface PublishedDoc { version: number; title: string; intro: string; sections: [string, Block[]][]; published_at: string }
interface Public { terms_version: string; reaccept: boolean; docs: Record<string, PublishedDoc> }
interface MyTerms { current: string; reaccept: boolean; mine: string | null; accepted_at: string | null; must_accept: boolean }

/** Published pages: their version and date (the page shows it instead of the built-in date). */
export const LEGAL_META: Record<string, { version: number; published_at: string }> = {};

const isBlock = (b: unknown): b is Block => typeof b === 'string' || (Array.isArray(b) && b.every(i => typeof i === 'string'));
const validSections = (s: unknown): s is [string, Block[]][] =>
  Array.isArray(s) && s.length > 0 && s.every(x => Array.isArray(x) && x.length === 2 && typeof x[0] === 'string' && Array.isArray(x[1]) && x[1].every(isBlock));

/** Use what the database sent (exported for tests). A malformed page is skipped, so the built-in text stays. */
export function applyLegal(p: Public): void {
  if (typeof p.terms_version === 'string') setTermsVersion(p.terms_version);
  for (const [key, d] of Object.entries(p.docs ?? {})) {
    const cur = DOCS[key];
    if (!cur || !d || typeof d.title !== 'string' || !validSections(d.sections)) continue;
    DOCS[key] = { ...cur, title: d.title, intro: typeof d.intro === 'string' ? d.intro : '', sections: d.sections };
    LEGAL_META[key] = { version: Number(d.version), published_at: String(d.published_at) };
  }
}

/** Loads and applies. Resolves true when something was applied. Never throws. */
export async function syncLegal(): Promise<boolean> {
  if (!backendEnabled()) return false;
  try {
    const p = (await fromBoot<Public>('legal')) ?? await call<Public>('legal_public');
    if (!p || typeof p.terms_version !== 'string') return false;
    applyLegal(p);
    return true;
  } catch { return false; }
}

let asking = false;
/** After sign-in: when staff require the new terms and this player accepted an older version, ask. Quiet before 0029. */
export async function checkTerms(): Promise<void> {
  if (asking || !backendEnabled()) return;
  let t: MyTerms;
  try { t = await call<MyTerms>('my_terms'); } catch { return; }
  if (!t?.must_accept) return;
  setTermsVersion(t.current);
  asking = true;
  const m = modal(`<h2>We updated our Terms of Service</h2>
    <p>The terms changed to version <b>${esc(t.current)}</b>${t.mine ? ` (you accepted version ${esc(t.mine)})` : ''}. Please read them, then accept to keep playing. Until you do, new bets are paused; you can still look around, cash out and leave games.</p>
    <p><a href="#/terms" target="_blank" rel="noopener">Read the Terms of Service</a> · <a href="#/privacy" target="_blank" rel="noopener">Privacy Policy</a> (open in a new tab)</p>
    <div class="row gap"><button class="btn btn-primary" id="tcAccept" type="button">I have read and accept them</button><button class="btn btn-ghost" id="tcOut" type="button">Sign out</button></div>`,
    { label: 'Updated Terms of Service', onClose: () => { asking = false; } });
  const box = m.el as HTMLElement;
  box.querySelector('#tcAccept')?.addEventListener('click', async () => {
    try { await call('accept_terms', { p_version: t.current }); toast('Thank you. You can play again.', 'win'); m.close(); }
    catch (e) { toast(explain(e as { message?: string }), 'error'); }
  });
  box.querySelector('#tcOut')?.addEventListener('click', () => { m.close(); void signOut(); });
}

/** For tests. */
export const termsVersionNow = (): string => TERMS_VERSION;
