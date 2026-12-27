import { renderNote } from '@knowledge/markdown';
import { describe, expect, it } from 'vitest';
import {
  BACKLINKS_ID,
  BODY_ID,
  BOOKS_ID,
  COMMENTS_ID,
  DRAFT_LINKS_ID,
  holdsAnchor,
} from './note-sections';

describe('読む画面の欄の id', () => {
  it('同じ文字の見出しが本文にあっても、見出しのアンカーと重ならない', async () => {
    const ids = [BODY_ID, BOOKS_ID, COMMENTS_ID, BACKLINKS_ID, DRAFT_LINKS_ID];
    const titles = ['Body', 'Books', 'Comments', 'Backlinks', 'Draft links', ...ids];
    const { html } = await renderNote(titles.map((title) => `# ${title}`).join('\n\n'));
    const anchors = [...html.matchAll(/ id="([^"]*)"/g)].map((m) => m[1]);
    expect(anchors).toHaveLength(titles.length);
    for (const id of ids) expect(anchors).not.toContain(id);
  });
});

describe('本文が持つアンカー（holdsAnchor）', () => {
  it('見出しのアンカーが同じなら真。前半だけが同じ見出しや、本文の文字では偽', async () => {
    const holds = async (markdown: string) =>
      holdsAnchor((await renderNote(markdown)).html, 'comments');
    expect(await holds('> ## Comments')).toBe(true);
    expect(await holds('## Comments 2\n\nid=comments')).toBe(false);
  });
});
