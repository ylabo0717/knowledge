import { globSync, readFileSync } from 'node:fs';
import { type MessageFormatElement, parse, TYPE } from '@formatjs/icu-messageformat-parser';
import { expect, it } from 'vitest';
import ja from '../messages/ja.json';

/**
 * 検証の手順書（verify-knowledge スキル）は、画面の部品を「`button "公開する"`」のように役割と名前で探す。
 * 画面の文言を変えても手順書は一緒には変わらず、次に使う人が見つからない部品を探すことになるので、名前のずれをここで落とす。
 * 利用者のデータの名前は、`link "<題>"` や `link "<代替テキスト>（外部の画像は表示されません）"` のように書くか、「人事の手順」の `link` のように名前の外に書く
 */
const steps = new URL('../../../.claude/skills/verify-knowledge/', import.meta.url).pathname;
const ROLES =
  'alert|alertdialog|button|checkbox|combobox|dialog|group|heading|img|link|listbox|menuitem|navigation|option|radio|region|searchbox|status|switch|tab|textbox';

type Tree = { [name: string]: string | Tree };
const wordsIn = (tree: Tree): string[] =>
  Object.values(tree).flatMap((value) => (typeof value === 'string' ? [value] : wordsIn(value)));

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

/** 文言に当たる正規表現。差し込む値には何でも入る。件数などで形が変わる文言は、形ごとに返す */
const patterns = (elements: MessageFormatElement[]): string[] =>
  elements.reduce<string[]>(
    (heads, element) => heads.flatMap((head) => forms(element).map((form) => head + form)),
    [''],
  );
const forms = (element: MessageFormatElement): string[] => {
  switch (element.type) {
    case TYPE.literal:
      return [escaped(element.value)];
    case TYPE.tag:
      return patterns(element.children);
    case TYPE.select:
    case TYPE.plural:
      return Object.values(element.options).flatMap((option) => patterns(option.value));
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
const names = wordsIn(ja)
  .flatMap((text) => parts(parse(text)))
  .flatMap(patterns)
  .filter((name) => /\p{L}/u.test(name))
  .map((name) => new RegExp(`^${name}$`));

/** 訳さないので文言のファイルに置いていない、画面の名前 */
const UNTRANSLATED = new Set(['knowledge', 'Markdown']);

/** 部品を探す書き方。手順書の `button "公開する"` と、スクリプトの getByRole('button', { name: '公開する' }) */
const LOOKUPS = [
  new RegExp(`\`(?:${ROLES}) "([^"\`]+)"`, 'g'),
  /getByRole\('\w+', \{\s*name: '([^']+)'/g,
];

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
