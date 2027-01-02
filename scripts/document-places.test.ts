import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, it } from 'vitest';

/**
 * 文書を置いてよい場所。試しや測定の記録、設計の説明を Markdown で残すと、コードを変えても一緒に直されず、古い説明が正本に見える。
 * 理由はそれを守るコードのすぐ上のコメントに、その変更の結果はプルリクエストの説明に書く。
 */
const PLACES = [
  // リポジトリの入口
  /^((README|SCOPE)(\.en)?|CONTRIBUTING|SECURITY|CLAUDE|AGENTS|REVIEW)\.md$/,
  // 導入する人に配る手順
  /^deploy\/README(\.en)?\.md$/,
  // 使っている第三者のものの一覧
  /^docs\/third-party(\.en)?\.md$/,
  // GitHub Releases に載せる文。タグと違う名前だと公開のときに見つからないので、形も確かめる
  /^release-notes\/v\d+\.\d+\.\d+\.md$/,
  // 手順のスキル、利用者に配るプラグイン、アプリの「使い方」
  /^(\.claude\/skills|plugins\/knowledge|packages\/manual\/pages)\//,
];

it('Markdown の文書は、決めた場所にだけ置く', () => {
  const documents = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '*.md'],
    { cwd: join(import.meta.dirname, '..'), encoding: 'utf8' },
  )
    .split('\0')
    .slice(0, -1);
  expect(
    documents.filter((path) => !PLACES.some((place) => place.test(path))),
    [
      'ここには文書を置けない。書く内容によって、次のどれかに移す。',
      '- なぜそうしたか: それを守るコードのすぐ上のコメント',
      '- 試した結果や測った値: プルリクエストの説明か artifacts',
      '- くり返し使う手順: .claude/skills/ のスキル',
    ].join('\n'),
  ).toEqual([]);
});
