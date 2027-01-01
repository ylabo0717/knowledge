import { expect, it } from 'vitest';
import { oneSidedChanges } from './translations.mjs';

type Files = Record<string, string>;
const placesIn = (file: string, before: Files, after: Files) =>
  oneSidedChanges(
    file,
    (path: string) => before[path],
    (path: string) => ({ ...before, ...after })[path],
  );

const JA = 'apps/web/messages/ja.json';
const EN = 'apps/web/messages/en.json';
const messages = {
  [JA]: '{ "DAILY": { "CONFLICT": "チェックを外して戻す", "OTHER": "ほか" } }',
  [EN]: '{ "DAILY": { "CONFLICT": "Clear the check", "OTHER": "Other" } }',
};
const meaning = '{ "DAILY": { "CONFLICT": "日付を指定せずに戻す", "OTHER": "ほか" } }';

it('日本語の文言を変えて英語を変えていないキーを示す。ほかのキーの英語を変えても、直したことにはしない', () => {
  const other = '{ "DAILY": { "CONFLICT": "Clear the check", "OTHER": "Others" } }';
  expect(placesIn(JA, messages, { [JA]: meaning, [EN]: other })).toEqual(['DAILY.CONFLICT']);
  expect(placesIn(EN, messages, { [JA]: meaning, [EN]: other })).toEqual(['DAILY.OTHER']);
});

it('両方の言語で変えた文言は示さない', () => {
  const both = '{ "DAILY": { "CONFLICT": "Restore without a date", "OTHER": "Other" } }';
  expect(placesIn(JA, messages, { [JA]: meaning, [EN]: both })).toEqual([]);
});

const HELP_JA = 'packages/manual/pages/ja/edit.md';
const HELP_EN = 'packages/manual/pages/en/edit.md';
const help = {
  [HELP_JA]: '# 直す\n\n```\n# 例\n```\n\n## 削除する\n\n一覧で押す\n',
  [HELP_EN]: '# Edit\n\n```\nexample\n```\n\n## Delete\n\nIn the list\n',
};
const moved = help[HELP_JA].replace('一覧で', '編集画面で');

it('「使い方」で、片方の言語だけを変えた節を示す。コードの中の # は見出しと数えない', () => {
  const elsewhere = help[HELP_EN].replace('# Edit', '# Edit a note');
  expect(placesIn(HELP_JA, help, { [HELP_JA]: moved, [HELP_EN]: elsewhere })).toEqual(['削除する']);
  const both = help[HELP_EN].replace('In the list', 'In the editor');
  expect(placesIn(HELP_JA, help, { [HELP_JA]: moved, [HELP_EN]: both })).toEqual([]);
});

it('節を片方の言語だけに足したら示す。両方に足しても、ほかの節を片方だけ直していれば示す', () => {
  const added = { [HELP_JA]: `${moved}\n## 戻す\n` };
  expect(placesIn(HELP_JA, help, added)).toEqual(['見出しの数']);
  const both = { ...added, [HELP_EN]: `${help[HELP_EN]}\n## Restore\n` };
  expect(placesIn(HELP_JA, help, both)).toEqual(['削除する']);
  expect(placesIn(HELP_EN, help, both)).toEqual([]);
});

it('両方の言語で別の節を消したら、片方だけで消した節を示す。同じ節を消したなら示さない', () => {
  const before = {
    [HELP_JA]: `${help[HELP_JA]}\n## 戻す\n`,
    [HELP_EN]: `${help[HELP_EN]}\n## Restore\n`,
  };
  const noDelete = before[HELP_EN].replace('## Delete\n\nIn the list\n\n', '');
  expect(placesIn(HELP_JA, before, { [HELP_JA]: help[HELP_JA], [HELP_EN]: noDelete })).toEqual([
    '戻す',
  ]);
  expect(placesIn(HELP_JA, before, help)).toEqual([]);
  // ほかの節を片方だけ直していても、消した節を隠さない
  expect(placesIn(HELP_JA, before, { [HELP_JA]: moved, [HELP_EN]: noDelete })).toEqual([
    '削除する',
    '戻す',
  ]);
  const edited = help[HELP_JA].replace('# 直す', '# ノートを直す');
  expect(placesIn(HELP_JA, before, { [HELP_JA]: edited, [HELP_EN]: noDelete })).toEqual([
    'ノートを直す',
    '直す',
    '戻す',
  ]);
});

it.each(['CONTRIBUTING.md', 'CONTRIBUTING.en.md', 'apps/web/lib/a.ts'])(
  '対になる言語のない %s は見ない',
  (file) => {
    expect(placesIn(file, { [file]: '# 手順\n' }, { [file]: '# 新しい手順\n' })).toEqual([]);
  },
);
