import { readManual } from '@knowledge/manual';
import { expect, it } from 'vitest';
import { AVOIDED_WORDS } from '../../lib/testing/avoided-words';
import en from '../../messages/en.json';
import ja from '../../messages/ja.json';

type Tree = { [name: string]: string | Tree };

const wordsIn = (tree: Tree): string[] =>
  Object.values(tree).flatMap((value) => (typeof value === 'string' ? [value] : wordsIn(value)));

const messages = { ja: new Set(wordsIn(ja)), en: new Set(wordsIn(en)) };
const pages = readManual();
const nameOf = ({ locale, slug }: (typeof pages)[number]) => `${locale}/${slug}`;

/** それぞれのページの本文で pattern に当たったもののうち、ok でないもの。「ページ: 文字」で返す */
const wrong = (pattern: RegExp, ok: (found: string, page: (typeof pages)[number]) => boolean) =>
  pages.flatMap((page) =>
    [...page.markdown.matchAll(pattern)].flatMap(([, found = '']) =>
      ok(found, page) ? [] : [`${nameOf(page)}: ${found}`],
    ),
  );

/**
 * 「使い方」の説明は、画面を変えても一緒には変わらず、古くなっても気づけない。機械で分かるずれは、ここで落とす。
 * 画像は撮り直す（verify-knowledge スキルの features/help.md）
 */
it('太字は画面のボタンやメニューの名前だけに使い、いまの画面の文言と同じに書く', () => {
  expect(wrong(/\*\*(.+?)\*\*/g, (name, { locale }) => messages[locale].has(name))).toEqual([]);
});

it('日本語の本文で、wording スキルの用語の表にある使わない言葉を使わない', () => {
  expect(
    pages
      .filter(({ locale }) => locale === 'ja')
      .flatMap((page) =>
        page.markdown
          .split('\n')
          .filter((line) => AVOIDED_WORDS.test(line))
          .map((line) => `${nameOf(page)}: ${line}`),
      ),
  ).toEqual([]);
});

it('ほかのページへのリンクと画像は、同じ言語の、あるものを指す', () => {
  const slugs = new Set(pages.map(({ slug }) => `/help/${slug}`));
  expect(
    wrong(/\]\((\/[^)#]*)/g, (path, { locale, imageSizes }) =>
      path.startsWith('/manual/')
        ? path.startsWith(`/manual/${locale}/`) && imageSizes.has(path)
        : slugs.has(path),
    ),
  ).toEqual([]);
});
