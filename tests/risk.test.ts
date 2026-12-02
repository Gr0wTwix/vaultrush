// Admin step F part 3 on the game site (migration 0028): the random device marker and the once-per-visit check-in.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const srv = vi.hoisted(() => ({ calls: [] as [string, any][], fail: false }));
vi.mock('../src/backend.js', async orig => ({
  ...(await orig<typeof import('../src/backend.js')>()),
  call: async (fn: string, args: any) => { srv.calls.push([fn, args]); if (srv.fail) throw new Error('function track_visit does not exist'); return { ok: true }; },
}));
const { DEVICE_KEY, deviceId, resetTrackVisit, trackVisit } = await import('../src/risk.js');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

beforeEach(() => { srv.calls = []; srv.fail = false; localStorage.clear(); resetTrackVisit(); });

describe('device marker', () => {
  it('is a random UUID kept under vaultrush.device, made once', () => {
    const a = deviceId();
    expect(a).toMatch(UUID);
    expect(localStorage.getItem(DEVICE_KEY)).toBe(a);
    expect(deviceId()).toBe(a);
  });
  it('replaces anything in the slot that is not a UUID', () => {
    localStorage.setItem(DEVICE_KEY, 'tampered');
    expect(deviceId()).toMatch(UUID);
  });
  it('is null when local storage is blocked', () => {
    const spy = vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(deviceId()).toBeNull();
    spy.mockRestore();
  });
});

describe('visit check-in', () => {
  it('sends the marker once per page load and account, and again for another account', async () => {
    await trackVisit('u1'); await trackVisit('u1');
    expect(srv.calls).toEqual([['track_visit', { p_device: deviceId() }]]);
    await trackVisit('u2');
    expect(srv.calls).toHaveLength(2);
  });
  it('fails quietly before the database has it', async () => {
    srv.fail = true;
    await expect(trackVisit('u1')).resolves.toBeUndefined();
  });
  it('runs only after a cloud sign-in', () => {
    const auth = readFileSync(resolve(__dirname, '..', 'src', 'auth.ts'), 'utf8');
    expect(auth).toMatch(/event === 'SIGNED_IN' \|\| event === 'INITIAL_SESSION'\)\) \{[^}]*void trackVisit\(uid\)/);
  });
});
