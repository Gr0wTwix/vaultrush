// Live drops: a drop another browser shared is only shown. Before this fix, a drop carrying my own name (the same account open in two tabs
// or on two devices) was shared again, so the pages sent the same items back and forth for ever and the strip kept filling with them.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const live = vi.hoisted(() => ({ shared: [] as any[], onDrop: null as null | ((d: any) => void), onBet: null as null | ((b: any) => void) }));
vi.mock('../src/live.js', async orig => ({
  ...(await orig<typeof import('../src/live.js')>()),
  shareDrop: (d: any) => { live.shared.push(d); },
  shareBet: () => undefined,
  listenFeed: (b: any, d: any) => { live.onBet = b; live.onDrop = d; },
}));
const { drops, pushDrop, startFeed } = await import('../src/feed.js');
const { state } = await import('../src/state.js');
const { GS } = await import('../src/game-settings.js');
const { CASES } = await import('../src/data.js');
const flush = async (): Promise<void> => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

beforeEach(() => { live.shared = []; GS.simulated = false; state.name = 'Nova'; state.bestDrop = null as any; drops.length = 0; });

describe('live drops', () => {
  it('my own drop is shown, shared once and counted as my best', () => {
    const item = CASES[0]!.entries[0]!.item;
    pushDrop({ user: 'Nova', item, source: CASES[0]!.name });
    expect(live.shared).toHaveLength(1);
    expect(state.bestDrop?.id).toBe(item.id);
    expect(drops[0]?.user).toBe('Nova');
  });

  it('a drop from another browser with my name is shown but never shared again or counted as mine', async () => {
    vi.useFakeTimers();
    startFeed();
    vi.useRealTimers();
    const item = CASES[0]!.entries[0]!.item;
    live.onDrop!({ user: 'Nova', itemId: item.id, source: CASES[0]!.name });
    await flush();
    expect(drops[0]).toMatchObject({ user: 'Nova', item: { id: item.id } });
    expect(live.shared).toEqual([]);
    expect(state.bestDrop).toBeNull();
  });
});
