// Account > Cloud Account: asking staff about your data (admin step G part 1, migration 0029). Downloading and deleting stay self-service
// on the same page; this is for everything else (a copy explained, a correction, deletion help, restricting or objecting to a use). Staff
// answer each request on the admin site and the answer shows here. Before 0029 the card is not shown.
import { call, explain } from './backend.js';
import { esc, toast } from './ui.js';

export interface MyRequest { id: number; kind: string; note: string; status: 'pending' | 'done' | 'declined' | 'withdrawn'; at: string; handled_at: string | null; response: string | null }
export const KINDS: [string, string][] = [
  ['access', 'A copy of my data, or questions about it'], ['correction', 'Correct something that is wrong'], ['erasure', 'Help deleting my data'],
  ['restriction', 'Stop using my data for something for now'], ['objection', 'Object to a use of my data'], ['other', 'Something else about my data'],
];
const KIND = Object.fromEntries(KINDS);
const STATUS: Record<string, string> = { pending: 'waiting for staff', done: 'answered', declined: 'declined', withdrawn: 'withdrawn' };
const day = (iso: string): string => new Date(iso).toLocaleDateString([], { dateStyle: 'medium' });

/** Draws the card into `box` (and again after every action). Shows nothing before migration 0029. */
export async function renderPrivacyRequests(box: HTMLElement): Promise<void> {
  let mine: MyRequest[];
  try { mine = await call<MyRequest[]>('my_privacy_requests'); } catch { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="ac-card privacy-req"><h3>Ask staff about your data</h3>
    <p class="ac-note">To download or delete your data, use the buttons above. For anything else (a correction, restricting or objecting to a use, or a question), ask here and staff will answer on this page.</p>
    <label class="small" for="prKind">What you are asking for</label><select id="prKind">${KINDS.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select>
    <label class="small" for="prNote">Details (needed for a correction or something else)</label><textarea id="prNote" maxlength="1000" rows="3"></textarea>
    <button class="btn btn-primary" id="prSend" type="button">Send to staff</button>
    ${mine.length ? `<ul class="pr-list">${mine.map(r => `<li data-r="${r.id}"><b>${esc(KIND[r.kind] ?? r.kind)}</b> · ${esc(day(r.at))} · <span class="pr-${r.status}">${esc(STATUS[r.status] ?? r.status)}</span>
      ${r.note ? `<br><span class="muted small">${esc(r.note)}</span>` : ''}${r.response ? `<br>Staff answer: ${esc(r.response)}` : ''}
      ${r.status === 'pending' ? ' <button class="btn btn-ghost btn-sm" data-withdraw="' + r.id + '" type="button">Withdraw</button>' : ''}</li>`).join('')}</ul>` : ''}</div>`;
  box.querySelector('#prSend')?.addEventListener('click', async () => {
    const kind = (box.querySelector('#prKind') as HTMLSelectElement).value, note = (box.querySelector('#prNote') as HTMLTextAreaElement).value;
    try { await call('request_privacy', { p_kind: kind, p_note: note }); toast('Sent to staff'); }
    catch (e) { toast(explain(e as { message?: string }), 'error'); return; }
    await renderPrivacyRequests(box);
  });
  box.querySelectorAll<HTMLButtonElement>('[data-withdraw]').forEach(b => b.addEventListener('click', async () => {
    try { await call('withdraw_privacy_request', { p_id: Number(b.dataset['withdraw']) }); toast('Request withdrawn'); } catch (e) { toast(explain(e as { message?: string }), 'error'); }
    await renderPrivacyRequests(box);
  }));
}
