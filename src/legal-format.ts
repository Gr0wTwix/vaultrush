// The plain-text format the admin site's legal editor uses for a page body, and its conversion to and from the stored form
// ([[heading, [paragraph or list, ...]], ...]). The format:
//
//   ## 1. A heading            starts a section
//   Any other line             is part of a paragraph; a blank line ends the paragraph
//   - an item                  a bulleted list (consecutive "- " lines form one list)
//
// "{terms_version}" anywhere is replaced by the terms version in force when the page is drawn.
import type { Block } from './legal-docs.js';

export type Sections = [string, Block[]][];

export function toMarkup(sections: Sections): string {
  return sections.map(([h, blocks]) => [`## ${h}`, ...blocks.map(b => (Array.isArray(b) ? b.map(i => `- ${i}`).join('\n') : b))].join('\n\n')).join('\n\n');
}

/** Parses the editor text. Returns the sections, or the first problem with its line number. */
export function fromMarkup(text: string): { sections: Sections } | { error: string } {
  const sections: Sections = [];
  let para: string[] = [], list: string[] | null = null, n = 0;
  const flush = (): void => {
    const cur = sections[sections.length - 1];
    if (para.length && cur) cur[1].push(para.join(' '));
    if (list && cur) cur[1].push(list);
    para = []; list = null;
  };
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    n++;
    const line = raw.trim();
    if (!line) { flush(); continue; }
    if (line.startsWith('## ')) {
      flush();
      const h = line.slice(3).trim();
      if (!h) return { error: `Line ${n}: the heading is empty.` };
      sections.push([h, []]);
      continue;
    }
    if (!sections.length) return { error: `Line ${n}: start with a heading line ("## 1. Title").` };
    if (line === '-' || line.startsWith('- ')) {
      if (para.length) flush();
      const item = line.slice(1).trim();
      if (!item) return { error: `Line ${n}: the list item is empty.` };
      (list ??= []).push(item);
    } else {
      if (list) flush();
      para.push(line);
    }
  }
  flush();
  if (!sections.length) return { error: 'Write at least one section ("## 1. Title" and some text under it).' };
  const empty = sections.find(([, b]) => !b.length);
  if (empty) return { error: `The section "${empty[0]}" has no text under it.` };
  return { sections };
}
