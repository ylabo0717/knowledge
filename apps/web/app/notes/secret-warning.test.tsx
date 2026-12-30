import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { SecretWarning } from './secret-warning';

const finding = { ruleId: 'github-pat', description: 'トークン', line: 1, excerpt: 'ghp_****' };
const secrets = {
  findings: [
    { ...finding, place: 'title' as const, revision: null },
    { ...finding, place: 'tags' as const, revision: null },
    { ...finding, place: 'body' as const, revision: null, line: 3 },
    { ...finding, place: 'title' as const, revision: 2 },
    { ...finding, place: 'body' as const, revision: 1204, line: 1500 },
    // 同じ見え方のものは、版の番号をすべて並べて 1 行にする
    { ...finding, place: 'body' as const, revision: 1203, line: 1500 },
    // いまの内容の 2 つ目のタグ
    { ...finding, place: 'tags' as const, revision: null },
  ],
  complete: true,
};

const items = (locale: 'ja' | 'en') =>
  [
    ...renderToStaticMarkup(
      <WithMessages locale={locale}>
        <SecretWarning secrets={secrets} />
      </WithMessages>,
    ).matchAll(/<li>(.*?)<\/li>/g),
  ].map(([, text]) => text?.split(/ ?[(（]/)[0]);

it('どこで見つけたか（タイトル・タグ・本文の行・以前のバージョンの番号）を示す', () => {
  expect(items('ja')).toEqual([
    'タイトル',
    'タグ',
    '本文 3 行目',
    '以前のバージョン 2 のタイトル',
    '以前のバージョン 1204、1203 の本文 1500 行目',
  ]);
  expect(items('en')).toEqual([
    'Title',
    'Tags',
    'Body, line 3',
    'Earlier version 2: Title',
    'Earlier versions 1204 and 1203: Body, line 1500',
  ]);
});

it('調べきれなかったら、以前のバージョンも調べたときは、それも確認するよう伝える', () => {
  const html = (past: boolean) =>
    renderToStaticMarkup(
      <WithMessages>
        <SecretWarning secrets={{ findings: [], complete: false }} past={past} />
      </WithMessages>,
    );
  expect(html(true)).toContain('以前のバージョンも含めて');
  expect(html(false)).not.toContain('以前のバージョン');
});
