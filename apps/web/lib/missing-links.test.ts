import { expect, it } from 'vitest';
import { jaBodyWords } from '../i18n/testing';
import { refreshMissingLinks } from './missing-links';

const title = '荷揃率';
const href = `/notes/new?title=${encodeURIComponent(title)}`;
const html = `<a href="${href}" class="wikilink wikilink-missing">${title}</a><a href="/notes/fixed" class="wikilink">${title}</a>`;
const read = (...ids: string[]) =>
  refreshMissingLinks(
    html,
    {
      titleCandidates: async () => ({
        notes: ids.map((id, index) => ({ id, number: index + 1, title })),
      }),
    },
    jaBodyWords.cards,
    'ja',
  );

it('未作成の場合だけ新規作成と示し、後から公開されたら固定済みのリンクに触らず読める候補を示す', async () => {
  expect(await read()).toContain('新規作成');
  const single = await read('one');
  expect(single).toContain('href="/notes/one"');
  expect(single).toContain('href="/notes/fixed"');
  expect(single).not.toContain('新規作成');
  const many = await read('one', 'two');
  expect(many).toContain('荷揃率 #1');
  expect(many).toContain('荷揃率 #2');
  expect(many).not.toContain('/notes/new');
});
it('照合に失敗しても未作成と決めず検索を案内する', async () => {
  const shown = await refreshMissingLinks(
    html,
    {
      titleCandidates: async () => {
        throw new Error('network');
      },
    },
    jaBodyWords.cards,
    'ja',
  );
  expect(shown).toContain('/search?q=');
  expect(shown).not.toContain('/notes/new');
});
