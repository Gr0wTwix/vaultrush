// @vitest-environment node
// Text colours against the backgrounds they sit on (WCAG 2.1 AA: 4.5 to 1 for normal text). The quietest text colour, --dim, was 3.1 to 3.4 to 1.
// It stays the quietest of the three text colours, so the look keeps its order: text, muted, dim.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../src/css/app.css', import.meta.url), 'utf8');
const token = (name: string): string => { const m = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css); if (!m) throw new Error(`no --${name}`); return m[1]!; };
const lum = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string): number => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number]; return (hi + 0.05) / (lo + 0.05); };

describe('text colours', () => {
  it('--dim reads at 4.5 to 1 or better on the page, the chat and a panel', () => {
    for (const bg of ['bg', 'bg2', 'panel']) expect(ratio(token('dim'), token(bg)), `--dim on --${bg}`).toBeGreaterThanOrEqual(4.5);
  });
  it('--dim still passes as large text and as an icon colour on the lighter panels (3 to 1)', () => {
    for (const bg of ['panel2', 'panel3']) expect(ratio(token('dim'), token(bg)), `--dim on --${bg}`).toBeGreaterThanOrEqual(3);
  });
  it('--muted and --text read on every background', () => {
    for (const bg of ['bg', 'bg2', 'panel', 'panel2', 'panel3']) {
      expect(ratio(token('muted'), token(bg)), `--muted on --${bg}`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(token('text'), token(bg)), `--text on --${bg}`).toBeGreaterThanOrEqual(7);
    }
  });
  it('the order stays: text is the brightest, dim the quietest', () => {
    expect(lum(token('text'))).toBeGreaterThan(lum(token('muted')));
    expect(lum(token('muted'))).toBeGreaterThan(lum(token('dim')));
  });
});
