import type { ManualPage, ManualRepository } from '@knowledge/core';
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
    });

    it('入れた順に、言語ごとに読める。入れ替えると、なくなったページは消える', async () => {
      const manual = await create();
      expect(await manual.list('ja')).toEqual([]);

      await manual.replaceAll([page('b'), page('a'), page('a', 'en', 'A')]);
      expect(await manual.list('ja')).toEqual([
        { slug: 'b', section: 'write', title: 'b' },
        { slug: 'a', section: 'write', title: 'a' },
      ]);
      expect(await manual.list('en')).toEqual([{ slug: 'a', section: 'write', title: 'A' }]);
      expect(await manual.find('en', 'a')).toEqual(page('a', 'en', 'A'));
      expect(await manual.find('en', 'b')).toBeNull();

      await manual.replaceAll([page('a', 'ja', '新しい題'), page('c')]);
      expect((await manual.list('ja')).map(({ title }) => title)).toEqual(['新しい題', 'c']);
      expect(await manual.find('ja', 'b')).toBeNull();
      expect(await manual.list('en')).toEqual([]);

      await manual.replaceAll([]);
      expect(await manual.list('ja')).toEqual([]);
    });

    it('同時に入れ替えても、どれか 1 回分のページだけが残る', async () => {
      const manual = await create();
      const sets = ['x', 'y', 'z'].map((title) => [page('a', 'ja', title), page(title)]);
      await Promise.all(sets.map((pages) => manual.replaceAll(pages)));
      const titles = (await manual.list('ja')).map(({ title }) => title);
      expect(['x', 'y', 'z'].map((title) => [title, title])).toContainEqual(titles);
    });
  });
}
