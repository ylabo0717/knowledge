import { describe, expect, it } from 'vitest';
import type { ManualSource, SearchableManualPage } from '../domain/manual.js';
import type { Viewer } from '../domain/note.js';
import type { ManualRepository, RenderedMarkdown } from '../ports/index.js';
import { listManual, replaceManual } from './manual.js';

const session: Viewer = { kind: 'session', userId: 'u-1', role: 'member' };
const start: ManualSource = {
  locale: 'ja',
  slug: 'getting-started',
  section: 'start',
  markdown: '# はじめに\n\n本文\n\n続き\n',
  imageSizes: new Map(),
};
const invite: ManualSource = {
  locale: 'ja',
  slug: 'users',
  section: 'admin',
  markdown: '# 使う人を管理する\n\n本文\n',
  imageSizes: new Map(),
};

function setup(rendered: Partial<RenderedMarkdown> | null = {}) {
  const state: { pages: SearchableManualPage[] } = { pages: [] };
  const manual: ManualRepository = {
    replaceAll: async (pages) => {
      state.pages = pages;
    },
    list: async (locale) => state.pages.filter((page) => page.locale === locale),
    find: async () => null,
  };
  const markdown = {
    render: async (body: string) =>
      rendered && {
        html: `<p>${body}</p>`,
        links: [],
        headings: [],
        excerpt: '',
        linkContexts: new Map(),
        mentions: [],
        ...rendered,
      },
  };
  return { deps: { manual, markdown }, state };
}

describe('「使い方」のページ', () => {
  it('先頭の見出しを題にし、残りを変換して、すべてのページを入れ替える', async () => {
    const { deps, state } = setup();
    await replaceManual(deps, [start]);
    expect(state.pages).toEqual([
      {
        locale: 'ja',
        slug: 'getting-started',
        section: 'start',
        title: 'はじめに',
        html: '<p>本文\n\n続き\n</p>',
        markdown: '本文\n\n続き\n',
        searchText: '本文 続き',
      },
    ]);
  });

  it('画像に縦横を書いて届く前に場所を空け、見える所まで来てから読み込ませる', async () => {
    const { deps, state } = setup({ html: '<p><img src="/manual/ja/a.png" alt="一覧"></p>' });
    const imageSizes = new Map([['/manual/ja/a.png', { width: 640, height: 360 }]]);
    await replaceManual(deps, [{ ...start, imageSizes }]);
    expect(state.pages[0]?.html).toBe(
      '<p><img src="/manual/ja/a.png" width="640" height="360" loading="lazy" alt="一覧"></p>',
    );
  });

  it('AI が読むときの本文からは、画面の写真だけを除く', async () => {
    const { deps, state } = setup();
    const markdown =
      '# はじめに\n\n**検索** を押します。\n\n![画面](/manual/ja/a.png)\n\n1. [次](/help/b) を読む\n';
    await replaceManual(deps, [{ ...start, markdown }]);
    expect(state.pages[0]?.markdown).toBe('**検索** を押します。\n\n1. [次](/help/b) を読む\n');
    expect(state.pages[0]?.html).toContain('![画面]');
  });

  it('言葉で探すときの本文は、画面で読める文字だけにする', async () => {
    const { deps, state } = setup({
      html: '<p>先頭に <code>## </code> と書き、<strong>検索</strong> を<a href="/help/b">押します</a>。</p>\n<p><img src="/a.png" alt="1 > 0"></p>\n<p>A &#x26; B &#x3C; C</p>',
    });
    await replaceManual(deps, [start]);
    expect(state.pages[0]?.searchText).toBe('先頭に ## と書き、検索 を押します。 A & B < C');
  });

  it('1 ページでも題がないか変換できなければ、前のページを残す', async () => {
    const { deps, state } = setup();
    await replaceManual(deps, [start]);
    const before = state.pages;
    await expect(
      replaceManual(deps, [start, { ...invite, markdown: '題のない本文\n' }]),
    ).rejects.toThrow('ja/users');
    await expect(
      replaceManual({ ...setup(null).deps, manual: deps.manual }, [start]),
    ).rejects.toThrow('ja/getting-started');
    expect(state.pages).toBe(before);
  });

  it('管理者のページは、画面にログインした管理者の一覧にだけ並ぶ', async () => {
    const { deps } = setup();
    await replaceManual(deps, [start, invite]);
    const slugsFor = async (viewer: Viewer) =>
      (await listManual(deps, viewer, 'ja')).map(({ slug }) => slug);
    expect(await slugsFor(session)).toEqual(['getting-started']);
    expect(await slugsFor({ ...session, role: 'admin' })).toEqual(['getting-started', 'users']);
    const token: Viewer = { kind: 'token', userId: 'u-1', tokenId: 't-1', scopes: ['notes:read'] };
    expect(await slugsFor(token)).toEqual(['getting-started']);
  });
});
