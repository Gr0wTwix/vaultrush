// The start-up call (0034): one request at start-up for six answers. Each part goes to the first sync that asks; later asks, and a database
// without 0034, fall back to each part's own function.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const srv = vi.hoisted(() => ({ calls: [] as string[], hasBoot: true }));
vi.mock('../src/backend.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/backend.js')>()),
  backendEnabled: () => true,
  call: async (fn: string) => {
    srv.calls.push(fn);
    if (fn === 'boot_public') { if (!srv.hasBoot) throw new Error('Could not find the function public.boot_public'); return { flags: ['beta'], site: { maintenance: false } }; }
    return `own:${fn}`;
  },
}));

import { fromBoot, resetBoot } from '../src/boot.js';

beforeEach(() => { srv.calls = []; srv.hasBoot = true; resetBoot(); });

describe('the start-up call', () => {
  it('is asked once for every part, and each part is handed out only the first time', async () => {
    expect(await Promise.all([fromBoot('flags'), fromBoot('site')])).toEqual([['beta'], { maintenance: false }]);
    expect(srv.calls).toEqual(['boot_public']);
    expect(await fromBoot('flags')).toBeUndefined();                          // a later ask (after sign-in) goes to the part's own function
    expect(await fromBoot('legal')).toBeUndefined();                          // a part the answer does not hold: ask on its own
  });
  it('a database without 0034: every part falls back to its own function', async () => {
    srv.hasBoot = false;
    expect(await fromBoot('catalogue')).toBeUndefined();
    expect(await fromBoot('rewards')).toBeUndefined();
    expect(srv.calls).toEqual(['boot_public']);                              // tried once, not once per part
  });
});
