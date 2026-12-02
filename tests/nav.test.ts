// Real page addresses (/crash instead of #/crash): moving between pages, the current path, and old #/ links.
import { beforeEach, describe, expect, it } from 'vitest';
import { currentPath, go, legacyHashPath, setNavigator } from '../src/nav.js';

let moves = 0;
beforeEach(() => { history.replaceState(null, '', '/'); moves = 0; setNavigator(() => { moves++; }); });

describe('moving between pages', () => {
  it('changes the address and tells the router, once per real move', () => {
    go('/crash');
    expect(location.pathname).toBe('/crash'); expect(moves).toBe(1);
    go('/crash');                                                            // already there: nothing happens (as #/ links behaved)
    expect(moves).toBe(1);
    go('/case/starter?x=1');
    expect(location.pathname + location.search).toBe('/case/starter?x=1'); expect(moves).toBe(2);
  });
  it('can replace the current entry instead of adding one (Back then skips it)', () => {
    const before = history.length;
    go('/profile'); go('/', { replace: true });
    expect(location.pathname).toBe('/'); expect(history.length).toBe(before + 1);
  });
  it('knows the current page without a trailing slash', () => {
    history.replaceState(null, '', '/battles/'); expect(currentPath()).toBe('/battles');
    history.replaceState(null, '', '/'); expect(currentPath()).toBe('/');
  });
});

describe('old #/ links', () => {
  it('are read as the page they meant; sign-in tokens and in-page anchors are not', () => {
    expect(legacyHashPath('#/crash')).toBe('/crash');
    expect(legacyHashPath('#/case/starter')).toBe('/case/starter');
    expect(legacyHashPath('#/?ref=Nova')).toBe('/?ref=Nova');
    expect(legacyHashPath('#/')).toBe('/');
    expect(legacyHashPath('#access_token=abc&type=recovery')).toBeNull();   // Supabase puts sign-in tokens here
    expect(legacyHashPath('#steam_token=abc')).toBeNull();
    expect(legacyHashPath('#main')).toBeNull();
    expect(legacyHashPath('')).toBeNull();
  });
});
