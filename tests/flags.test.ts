// Admin step G part 3 on the game site (migration 0031): feature flags.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const srv = vi.hoisted(() => ({ flags: [] as unknown, fail: false, calls: 0 }));
vi.mock('../src/backend.js', async orig => ({
  ...(await orig<typeof import('../src/backend.js')>()),
  backendEnabled: () => true,
  call: async () => { srv.calls++; if (srv.fail) throw new Error('function my_flags does not exist'); return srv.flags; },
}));
const { flag, flagsOn, syncFlags } = await import('../src/flags.js');

beforeEach(() => { srv.fail = false; srv.calls = 0; });

describe('feature flags', () => {
  it('are off until the database says otherwise, and report whether the set changed', async () => {
    expect(flag('new_lobby')).toBe(false);
    srv.flags = ['new_lobby', 'beta_chat'];
    expect(await syncFlags()).toBe(true);
    expect(flag('new_lobby')).toBe(true);
    expect(flagsOn()).toEqual(['beta_chat', 'new_lobby']);
    expect(await syncFlags()).toBe(false);
    srv.flags = ['beta_chat'];
    expect(await syncFlags()).toBe(true);
    expect(flag('new_lobby')).toBe(false);
  });
  it('keep what they had when the database is unreachable or before 0031, and ignore junk', async () => {
    srv.fail = true;
    expect(await syncFlags()).toBe(false);
    expect(flag('beta_chat')).toBe(true);
    srv.fail = false; srv.flags = 'nonsense';
    expect(await syncFlags()).toBe(false);
    srv.flags = ['ok', 42, null];
    await syncFlags();
    expect(flagsOn()).toEqual(['ok']);
  });
  it('are loaded at start-up and again after sign-in or sign-out', () => {
    const app = readFileSync(resolve(__dirname, '..', 'src', 'app.ts'), 'utf8');
    expect(app).toMatch(/fl = syncFlags\(\)/);
    expect(app).toMatch(/on\('auth', \(\) => \{ route\(true\); void syncFlags\(\)/);     // route(true): the same page drawn again in place
  });
});
