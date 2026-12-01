// Admin step G part 1 on the game site (migration 0029): published legal texts, the terms version in force, the "accept the new terms"
// prompt after sign-in, and the privacy request card.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const srv = vi.hoisted(() => ({ calls: [] as [string, any][], terms: null as any, requests: [] as any[], fail: '' }));
vi.mock('../src/backend.js', async orig => ({
  ...(await orig<typeof import('../src/backend.js')>()),
  backendEnabled: () => true,
  signOut: async () => { srv.calls.push(['signOut', null]); },
  call: async (fn: string, args: any) => {
    srv.calls.push([fn, args]);
    if (srv.fail === fn) throw new Error(fn === 'request_privacy' ? 'request_pending' : `function ${fn} does not exist`);
    if (fn === 'my_terms') return srv.terms;
    if (fn === 'accept_terms') { srv.terms = { ...srv.terms, mine: args.p_version, must_accept: false }; return srv.terms; }
    if (fn === 'my_privacy_requests') return srv.requests;
    if (fn === 'request_privacy') { srv.requests = [{ id: 9, kind: args.p_kind, note: args.p_note, status: 'pending', at: '2026-12-01T10:00:00Z', handled_at: null, response: null }, ...srv.requests]; return srv.requests; }
    if (fn === 'withdraw_privacy_request') { srv.requests = srv.requests.map(r => (r.id === args.p_id ? { ...r, status: 'withdrawn' } : r)); return srv.requests; }
    return null;
  },
}));
const { DOCS, render } = await import('../src/views/legal.js');
const { applyLegal, checkTerms, termsVersionNow, LEGAL_META } = await import('../src/legal-sync.js');
const { renderPrivacyRequests } = await import('../src/privacy-requests.js');
const flush = async (): Promise<void> => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
const BUILT_IN_REFUNDS = JSON.stringify(DOCS['refunds']);

beforeEach(() => { srv.calls = []; srv.fail = ''; document.body.innerHTML = '<div id="page"></div><div id="toasts"></div>'; });

describe('published legal texts', () => {
  it('a published page replaces the built-in text, keeps its kind, shows its date; the terms version follows the database', () => {
    applyLegal({ terms_version: '2026-12-01', reaccept: true, docs: {
      privacy: { version: 3, title: 'Privacy Policy', intro: 'New intro <b>', sections: [['1. Who', ['Short text.', ['one', 'two']]], ['2. Version', ['Terms {terms_version}.']]], published_at: '2026-12-01T09:00:00Z' },
      refunds: { version: 1, title: 'Bad', intro: '', sections: [['x', [42]]] as any, published_at: '2026-12-01T09:00:00Z' },
      nope: { version: 1, title: 'Unknown page', intro: '', sections: [['x', ['y']]], published_at: '2026-12-01T09:00:00Z' },
    } });
    expect(termsVersionNow()).toBe('2026-12-01');
    expect(JSON.stringify(DOCS['refunds'])).toBe(BUILT_IN_REFUNDS);                                    // malformed: the built-in text stays
    expect(DOCS['nope']).toBeUndefined();
    expect(LEGAL_META['privacy']).toEqual({ version: 3, published_at: '2026-12-01T09:00:00Z' });
    const el = document.getElementById('page') as HTMLElement;
    render(el, 'privacy');
    expect(el.textContent).toContain('Short text.');
    expect(el.textContent).toContain('Terms 2026-12-01.');
    expect(el.textContent).toContain('Version 2026-12-01 · last updated 2026-12-01');
    expect(el.innerHTML).toContain('New intro &lt;b&gt;');
    expect(el.querySelectorAll('.legal li')).toHaveLength(2);
  });
  it('the built-in terms page shows the version in force in place of the placeholder', () => {
    const el = document.getElementById('page') as HTMLElement;
    render(el, 'terms');
    expect(el.textContent).not.toContain('{terms_version}');
    expect(el.textContent).toContain('The current version is 2026-12-01');
  });
});

describe('accepting new terms', () => {
  it('asks only when the database says so', async () => {
    srv.terms = { current: '2026-12-01', reaccept: false, mine: '2026-11-21', accepted_at: null, must_accept: false };
    await checkTerms();
    expect(document.querySelector('#tcAccept')).toBeNull();
  });
  it('asks a player who accepted an older version; accepting sends the version in force and closes the box', async () => {
    srv.terms = { current: '2026-12-01', reaccept: true, mine: '2026-11-21', accepted_at: null, must_accept: true };
    await checkTerms();
    expect(document.body.textContent).toContain('you accepted version 2026-11-21');
    await checkTerms();                                                                                  // not twice
    expect(document.querySelectorAll('#tcAccept')).toHaveLength(1);
    (document.querySelector('#tcAccept') as HTMLButtonElement).click(); await flush();
    expect(srv.calls).toContainEqual(['accept_terms', { p_version: '2026-12-01' }]);
    expect(document.querySelectorAll('.modal-back:not(.out)')).toHaveLength(0);
  });
  it('can sign out instead, and stays quiet before the database has it', async () => {
    srv.terms = { current: '2026-12-01', reaccept: true, mine: '2026-11-21', accepted_at: null, must_accept: true };
    await checkTerms();
    (document.querySelector('#tcOut') as HTMLButtonElement).click(); await flush();
    expect(srv.calls.map(c => c[0])).toContain('signOut');
    srv.fail = 'my_terms';
    await expect(checkTerms()).resolves.toBeUndefined();
  });
});

describe('privacy requests card', () => {
  it('is hidden before the database has it', async () => {
    srv.fail = 'my_privacy_requests';
    const box = document.getElementById('page') as HTMLElement;
    await renderPrivacyRequests(box);
    expect(box.innerHTML).toBe('');
  });
  it('sends a request, lists it with its status and the staff answer, and can withdraw it', async () => {
    srv.requests = [{ id: 1, kind: 'access', note: '', status: 'done', at: '2026-11-30T10:00:00Z', handled_at: '2026-11-30T12:00:00Z', response: 'Use Download my data <ok>' }];
    const box = document.getElementById('page') as HTMLElement;
    await renderPrivacyRequests(box);
    expect(box.textContent).toContain('Staff answer: Use Download my data <ok>');
    (box.querySelector('#prKind') as HTMLSelectElement).value = 'correction';
    (box.querySelector('#prNote') as HTMLTextAreaElement).value = 'My name is wrong';
    (box.querySelector('#prSend') as HTMLButtonElement).click(); await flush(); await flush();
    expect(srv.calls).toContainEqual(['request_privacy', { p_kind: 'correction', p_note: 'My name is wrong' }]);
    expect(box.textContent).toContain('waiting for staff');
    (box.querySelector('[data-withdraw="9"]') as HTMLButtonElement).click(); await flush(); await flush();
    expect(srv.calls).toContainEqual(['withdraw_privacy_request', { p_id: 9 }]);
    expect(box.textContent).toContain('withdrawn');
  });
  it('shows the reason when the database refuses', async () => {
    srv.requests = [];
    const box = document.getElementById('page') as HTMLElement;
    await renderPrivacyRequests(box);
    srv.fail = 'request_privacy';
    (box.querySelector('#prSend') as HTMLButtonElement).click(); await flush();
    expect(document.getElementById('toasts')!.textContent).toContain('You already have a request waiting for staff.');
  });
});
