// The responsible-play overlays (the 18+ question, the reality check) are dialogs that cannot be dismissed without answering: a screen reader
// must hear what they ask. Each one is labelled by its own heading, and the page behind is switched off while it is open.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/accounts.js', async importOriginal => ({ ...(await importOriginal<typeof import('../src/accounts.js')>()), activeAccount: () => 'Mirage' }));

import { resetAccount, state } from '../src/state.js';
import { initRg } from '../src/rgui.js';

afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

describe('the 18+ question', () => {
  it('is a modal dialog named by its heading, with the page behind it switched off', () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div class="app"><button id="behind">x</button></div><div id="toasts"></div>';
    resetAccount(); state.rg.ageConfirmedAt = 0;
    initRg();
    const gate = document.querySelector('.rg-gate') as HTMLElement;
    expect(gate.getAttribute('role')).toBe('dialog');
    expect(gate.getAttribute('aria-modal')).toBe('true');
    const label = document.getElementById(gate.getAttribute('aria-labelledby') ?? '');
    expect(label?.textContent).toBe('Are you 18 or older?');
    expect(document.querySelector('.app')!.hasAttribute('inert')).toBe(true);
    expect(document.activeElement?.id).toBe('rgYes');
  });
});
