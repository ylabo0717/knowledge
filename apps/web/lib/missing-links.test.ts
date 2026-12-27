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
  expect(shown).toContain('aria-label="「荷揃率」を確認"');
  expect(shown).toContain('class="check-title" disabled');
  expect(shown).not.toContain('/notes/new');
});

it('初回は重複を除いて30件。続きは用語ごとの確認と検索ができる', async () => {
  const titles = Array.from({ length: 32 }, (_, i) => `題${i + 1}`);
  const input = [title, title, ...titles]
    .map(
      (name) =>
        `<a href="/notes/new?title=${encodeURIComponent(name)}" class="wikilink wikilink-missing">${name}</a>`,
    )
    .join('');
  let sent: string[] = [];
  const shown = await refreshMissingLinks(
    input,
    {
      titleCandidates: async ({ titles: requested }) => {
        sent = requested;
        return { notes: [] };
      },
    },
    jaBodyWords.cards,
    'ja',
  );
  expect(sent).toEqual([title, ...titles.slice(0, 29)]);
  expect(shown.match(/新規作成/g)).toHaveLength(31);
  expect(shown).toContain('「題31」を検索');
  expect(shown).toContain('「題32」を検索');
  expect(shown).toContain('「題31」を確認');
});
