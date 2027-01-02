import { readManual } from '@knowledge/manual';
import { expect, it } from 'vitest';
import { AVOIDED_WORDS } from '../../lib/testing/avoided-words';
import { messageTexts } from '../../lib/testing/message-texts';
import en from '../../messages/en.json';
import ja from '../../messages/ja.json';

/** 全体設定で変わる時間帯の名前（「今日のメモ（日本時間）」の「（日本時間）」）は、「使い方」には書かない */
const withoutZone = (text: string) => text.replace(/（{zone}）| \({zone}\)|・{zone}|, {zone}/, '');
const namesIn = (file: Parameters<typeof messageTexts>[0]) =>
  new Set(messageTexts(file).map(withoutZone));
const messages = { ja: namesIn(ja), en: namesIn(en) };
const pages = readManual();
const nameOf = ({ locale, slug }: (typeof pages)[number]) => `${locale}/${slug}`;

/** コードとして見せている、Markdown の書き方の例 */
const CODE = /`[^`]*`/g;

/** それぞれのページの、コードを除いた本文で pattern に当たったもののうち、ok でないもの。「ページ: 文字」で返す */
const wrong = (pattern: RegExp, ok: (found: string, page: (typeof pages)[number]) => boolean) =>
  pages.flatMap((page) =>
    [...page.markdown.replace(CODE, '').matchAll(pattern)].flatMap(([, found = '']) =>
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
