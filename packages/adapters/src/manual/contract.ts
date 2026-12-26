import type { ManualPage, ManualRepository, SearchableManualPage } from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/** 「使い方」のページの接続口に共通のテスト。どの実装も、このテストを通ること。create の時点でページはない */
export function describeManualRepository(name: string, create: () => Promise<ManualRepository>) {
  describe(`ManualRepository: ${name}`, () => {
    const page = (slug: string, locale: 'ja' | 'en' = 'ja', title = slug): ManualPage => ({
      locale,
      slug,
      section: 'write',
      title,
      html: `<p>${title}</p>`,
      markdown: `${title}\n`,
    });

    const searchable = (...args: Parameters<typeof page>): SearchableManualPage => ({
      ...page(...args),
      searchText: `${page(...args).title}\n`,
    });

    it('入れた順に、言語ごとに読める。入れ替えると、なくなったページは消える', async () => {
      const manual = await create();
      expect(await manual.list('ja')).toEqual([]);

      await manual.replaceAll([searchable('b'), searchable('a'), searchable('a', 'en', 'A')]);
      expect(await manual.list('ja')).toEqual([
        { slug: 'b', section: 'write', title: 'b' },
        { slug: 'a', section: 'write', title: 'a' },
      ]);
      expect(await manual.list('en')).toEqual([{ slug: 'a', section: 'write', title: 'A' }]);
      expect(await manual.find('en', 'a')).toEqual(page('a', 'en', 'A'));
      expect(await manual.find('en', 'b')).toBeNull();

      await manual.replaceAll([searchable('a', 'ja', '新しい題'), searchable('c')]);
      expect((await manual.list('ja')).map(({ title }) => title)).toEqual(['新しい題', 'c']);
      expect(await manual.find('ja', 'b')).toBeNull();
      expect(await manual.list('en')).toEqual([]);

      await manual.replaceAll([]);
      expect(await manual.list('ja')).toEqual([]);
    });

    it('言葉で探すと、どの語も題か本文に含むページだけを、題に含むものから並べる順に返す。HTML の書き方や記号には一致しない', async () => {
      const manual = await create();
      const read = {
        ...searchable('read', 'ja', 'ノートを探す'),
        searchText: '100% 公開中のものを探します。\n',
      };
      const write = {
        ...searchable('write', 'ja', 'ノートを公開する'),
        searchText: 'Tag を付けます。\n',
      };
      await manual.replaceAll([read, write, searchable('write', 'en', 'ノートを公開する')]);
      const found = async (...terms: string[]) =>
        (await manual.list('ja', { terms })).map(({ slug }) => slug);
      expect(await found('ノート')).toEqual(['read', 'write']);
      expect(await found('公開')).toEqual(['write', 'read']);
      expect(await found('ノート', 'tag')).toEqual(['write']);
      expect(await found('100%')).toEqual(['read']);
      expect(await found('%')).toEqual(['read']);
      expect(await found('<p>')).toEqual([]);
      expect(await found('公開', '見つからない')).toEqual([]);
    });

    it('wholeIdentifiers なら、語の識別子を識別子全体で照合し、題に含むものを先にする並びも同じ照合で決める', async () => {
      const manual = await create();
      await manual.replaceAll([
        { ...searchable('other', 'ja', 'v1.20 の変更'), searchText: '別の版\n' },
        { ...searchable('mixed', 'ja', 'v1.20 への移行'), searchText: 'v1.2 から移る\n' },
        { ...searchable('same', 'ja', 'V1.2 の変更'), searchText: '本文\n' },
      ]);
      const found = async (wholeIdentifiers?: boolean) =>
        (await manual.list('ja', { terms: ['v1.2'], wholeIdentifiers })).map(({ slug }) => slug);
      expect(await found(true)).toEqual(['same', 'mixed']);
      expect(await found()).toEqual(['other', 'mixed', 'same']);
    });

    it('同時に入れ替えても、どれか 1 回分のページだけが残る', async () => {
      const manual = await create();
      const sets = ['x', 'y', 'z'].map((title) => [
        searchable('a', 'ja', title),
        searchable(title),
      ]);
      await Promise.all(sets.map((pages) => manual.replaceAll(pages)));
      const titles = (await manual.list('ja')).map(({ title }) => title);
      expect(['x', 'y', 'z'].map((title) => [title, title])).toContainEqual(titles);
    });
  });
}
