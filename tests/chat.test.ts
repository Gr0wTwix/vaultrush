// The chat on the right. With a database the real chat is about to switch on (for a player, and read-only for a visitor who is not signed in, 0033), so a
// page load must not flash the simulated room (bot messages and a made-up "412 online"): it shows a quiet "connecting" line, then the real chat. The
// simulated room is only for a site without a database, or one whose database does not let visitors watch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const srv = vi.hoisted(() => ({ live: false, watching: false, backend: false, recent: [] as { id: number; display_name: string; body: string; created_at: string }[], online: [] as ((n: number) => void)[] }));
vi.mock('../src/backend.js', async importOriginal => ({ ...(await importOriginal<typeof import('../src/backend.js')>()), backendEnabled: () => srv.backend }));
vi.mock('../src/live.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/live.js')>()),
  isLive: () => srv.live,
  isWatching: () => srv.live && srv.watching,
  recentChat: async () => srv.recent,
  watchChat: async () => () => {},
  sendChat: async () => {},
  onOnline: (fn: (n: number) => void) => { srv.online.push(fn); return () => {}; },
}));

import { emit } from '../src/state.js';
import { initChat } from '../src/chat.js';

let root: HTMLElement;
const names = (): string[] => [...root.querySelectorAll('.msg-name')].map(n => n.textContent ?? '');
const mount = (): void => { root = document.createElement('aside'); document.body.append(root); initChat(root); };

beforeEach(() => { vi.useFakeTimers(); document.body.innerHTML = ''; srv.live = false; srv.watching = false; srv.backend = false; srv.recent = []; srv.online = []; });
afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

describe('a site without a database', () => {
  it('shows the simulated room straight away', () => {
    mount();
    expect(names().length).toBe(8);
    expect(root.querySelector('#onlineCount')!.textContent).toMatch(/^\d{3}$/);
    expect(root.querySelector('.chat-connecting')).toBeNull();
  });
});

describe('a site with a database (a player, or a visitor)', () => {
  beforeEach(() => { srv.backend = true; });

  it('shows no bot messages and no made-up online count while it connects', async () => {
    mount();
    expect(names()).toEqual([]);
    expect(root.querySelector('.chat-connecting')!.textContent).toContain('Connecting');
    expect(root.querySelector('#onlineCount')!.textContent).toBe('…');
    await vi.advanceTimersByTimeAsync(5000);
    expect(names()).toEqual([]);                                                       // and no bot starts talking in the meantime
  });

  it('swaps straight to the real chat when live play switches on, with the real online count', async () => {
    mount();
    srv.recent = [{ id: 1, display_name: 'Nova', body: 'hello', created_at: '' }, { id: 2, display_name: 'Quill', body: 'gl', created_at: '' }];
    srv.live = true; emit('live', true);
    await vi.advanceTimersByTimeAsync(50);
    expect(names()).toEqual(['Nova', 'Quill']);
    expect(root.querySelector('.chat-connecting')).toBeNull();
    srv.online.forEach(f => f(7));
    expect(root.querySelector('#onlineCount')!.textContent).toBe('7');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(names()).toEqual(['Nova', 'Quill']);                                        // the simulated room never starts
  });

  it('falls back to the simulated room only if the live chat never comes (a database that does not let visitors watch)', async () => {
    mount();
    await vi.advanceTimersByTimeAsync(6100);
    expect(names().length).toBe(8); expect(root.querySelector('.chat-connecting')).toBeNull();
  });

  it('a visitor watching the real chat is told to log in to write; a player is not', async () => {
    srv.recent = [{ id: 1, display_name: 'Nova', body: 'hello', created_at: '' }];
    srv.live = true; srv.watching = true; mount();
    await vi.advanceTimersByTimeAsync(50);
    expect(names()).toEqual(['Nova']);
    expect(root.querySelector('.msg-sys [data-auth-open="login"]')).not.toBeNull();
    srv.watching = false; emit('live', true);
    await vi.advanceTimersByTimeAsync(50);
    expect(root.querySelector('.msg-sys [data-auth-open="login"]')).toBeNull();
    expect(names()).toEqual(['Nova']);
  });

  it('signing out goes back to "connecting" (not the bots) while the view for visitors switches on', async () => {
    srv.live = true; mount();
    await vi.advanceTimersByTimeAsync(50);
    srv.live = false; emit('live', false);
    expect(root.querySelector('.chat-connecting')).not.toBeNull();
    expect(names()).toEqual([]);
    srv.live = true; srv.watching = true; srv.recent = [{ id: 2, display_name: 'Quill', body: 'gl', created_at: '' }]; emit('live', true);
    await vi.advanceTimersByTimeAsync(7000);
    expect(names()).toEqual(['Quill']);                                                // and the fallback timer did not bring the bots back
  });
});
