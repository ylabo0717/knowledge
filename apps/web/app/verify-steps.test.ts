import { globSync, readFileSync } from 'node:fs';
import { type MessageFormatElement, parse, TYPE } from '@formatjs/icu-messageformat-parser';
import { expect, it } from 'vitest';
import { messageTexts } from '../lib/testing/message-texts';
import ja from '../messages/ja.json';

/**
 * 検証の手順書（verify-knowledge スキル）は、画面の部品を「`button "公開する"`」のように役割と名前で探す。
 * 画面の文言を変えても手順書は一緒には変わらず、次に使う人が見つからない部品を探すことになるので、名前のずれをここで落とす。
 * 利用者のデータの名前は、`link "<題>"` や `link "<代替テキスト>（外部の画像は表示されません）"` のように書くか、「人事の手順」の `link` のように名前の外に書く
 */
const steps = new URL('../../../.claude/skills/verify-knowledge/', import.meta.url).pathname;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

// 手順書には具体的な数の代わりに「<数>」「<件数>」なども書ける
const quantity = '(?:[0-9]+(?:,[0-9]{3})*|<[^>]+>)';

/** 文言に当たる正規表現。件数などで形が変わる文言は、形ごとに返す */
const patterns = (elements: MessageFormatElement[]): string[] =>
  elements.reduce<string[]>(
    (heads, element, index) =>
      heads.flatMap((head) => forms(element, elements[index + 1]).map((form) => head + form)),
    [''],
  );
const forms = (element: MessageFormatElement, next: MessageFormatElement | undefined): string[] => {
  switch (element.type) {
    case TYPE.literal:
      return [escaped(element.value)];
    case TYPE.tag:
      return patterns(element.children);
    case TYPE.select:
    case TYPE.plural:
      return Object.values(element.options).flatMap((option) => patterns(option.value));
    case TYPE.argument:
      // 「{publishers}人」のように差し込む値の名前が count でない人数もある
      return [
        element.value === 'count' || (next?.type === TYPE.literal && /^ *人/.test(next.value))
          ? quantity
          : '.+',
      ];
    case TYPE.pound:
    case TYPE.number:
      return [quantity];
    default:
      return ['.+'];
  }
};

/** 文言と、その中のリンクなどの囲みの中身 */
const parts = (elements: MessageFormatElement[]): MessageFormatElement[][] => [
  elements,
  ...elements.flatMap((element) => (element.type === TYPE.tag ? parts(element.children) : [])),
];

/** 差し込む値と記号だけの文言（「{name}（{count}）」など）は、どんな名前にも当たってずれを見つけられないので使わない */
const names = messageTexts(ja)
  .flatMap((text) => parts(parse(text)))
  .flatMap(patterns)
  .filter((name) => /\p{L}/u.test(name))
  .map((name) => new RegExp(`^${name}$`));

/** 訳さないので文言のファイルに置いていない、画面の名前 */
const UNTRANSLATED = new Set(['knowledge', 'Markdown']);

/** 部品を探す書き方（`insert "…"` は部品ではなく、版の差分の行）。手順書の `button "公開する"` と、スクリプトの getByRole('button', { name: '公開する' }) */
const LOOKUPS = [/`(?!insert )[a-z]+ "([^"`]+)"/g, /getByRole\('\w+', \{\s*name: '([^']+)'/g];

it('検証の手順書とスクリプトに書いた画面の部品の名前は、いまの画面の文言にある', () => {
  const stale = globSync('**/*.{md,mjs}', { cwd: steps }).flatMap((file) => {
    const text = readFileSync(`${steps}${file}`, 'utf8');
    return LOOKUPS.flatMap((lookup) => [...text.matchAll(lookup)])
      .filter(([, name = '']) => {
        const words = name.replace(/^(?:<[^>]+>\s*)+/, '');
        return (
          words !== '' &&
          !UNTRANSLATED.has(words) &&
          !names.some((known) => known.test(name) || known.test(words))
        );
      })
      .map(({ 0: found, index }) => `${file}:${text.slice(0, index).split('\n').length} ${found}`);
  });
  expect(stale).toEqual([]);
});

it.each(['{count}人', '{publishers}人'])(
  '人数の文言 %s は部品の名前「読める人」には一致しない',
  (text) => {
    const matches = (name: string) =>
      patterns(parse(text)).some((pattern) => new RegExp(`^${pattern}$`).test(name));
    expect(matches('12人')).toBe(true);
    expect(matches('1,234人')).toBe(true);
    expect(matches('<人数>人')).toBe(true);
    expect(matches('読める人')).toBe(false);
  },
);
