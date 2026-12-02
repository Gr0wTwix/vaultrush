// The legal editor's plain-text format (admin step G part 1): every built-in page survives a round trip, and mistakes are named with a line.
import { describe, expect, it } from 'vitest';
import { DOCS, LEGAL_ORDER } from '../src/legal-docs.js';
import { fromMarkup, toMarkup } from '../src/legal-format.js';

describe('legal text format', () => {
  it('every built-in page converts to the editor text and back unchanged', () => {
    for (const k of LEGAL_ORDER) expect(fromMarkup(toMarkup(DOCS[k]!.sections as any))).toEqual({ sections: DOCS[k]!.sections });
  });
  it('joins lines into paragraphs, groups list items, splits on headings', () => {
    expect(fromMarkup('## A\nline one\nline two\n- x\n- y\nafter list\n\n## B\n\n- z')).toEqual({ sections: [['A', ['line one line two', ['x', 'y'], 'after list']], ['B', [['z']]]] });
  });
  it('names the first problem with its line', () => {
    expect(fromMarkup('text first')).toEqual({ error: 'Line 1: start with a heading line ("## 1. Title").' });
    expect(fromMarkup('## A\n- ')).toMatchObject({ error: expect.stringContaining('Line 2') });
    expect(fromMarkup('## A\n\n## B\ntext')).toEqual({ error: 'The section "A" has no text under it.' });
    expect(fromMarkup('  \n')).toMatchObject({ error: expect.stringContaining('at least one section') });
  });
  it('the built-in texts keep the terms version as a placeholder, filled in when drawn', () => {
    expect(JSON.stringify(DOCS['terms'])).toContain('{terms_version}');
    expect(JSON.stringify(DOCS)).not.toContain('${');
  });
});
