import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

/**
 * Markdown は、公開・投稿・保存のときに変換して結果を DB に保存し、読むときには変換しない。
 * 変換は本文の長さの 2 乗の時間がかかることがあるので、読む人の数や自動保存の回数だけ走らせない。
 * 変換する関数（markdown.render・markdown.textBlocks と、それを呼ぶ headingsOf・previewMarkdown）を呼んでよい所と、そのわけ
 */
const CONVERSIONS: Record<string, string> = {
  'packages/core/src/usecases/notes.ts publishNote': '公開した版の HTML を保存する',
  'packages/core/src/usecases/comments.ts renderComment': 'コメントを書いたときの HTML を保存する',
  'packages/core/src/usecases/site-guide.ts updateSiteGuide':
    '案内を保存したときの HTML を保存する',
  'packages/core/src/usecases/site-guide.ts siteGuideReader':
    '組み込みのひな形の HTML。初めの 1 回だけ変換して使い回す',
  'packages/core/src/usecases/manual.ts toPage': 'デプロイのときに「使い方」の HTML を保存する',
  'packages/core/src/usecases/notes.ts previewMarkdown': 'プレビュー。返すだけで保存しない',
  'apps/api/src/notes.ts previewRouter': 'POST /preview の口',
  'packages/core/src/usecases/notes.ts headingsOf': '見出しだけを取り出す。HTML は返さない',
  'packages/core/src/usecases/notes.ts getDraftSections': '下書きを節で読む',
  'packages/core/src/usecases/notes.ts editDraft': '下書きを節で直す',
  'packages/core/src/usecases/suggestions.ts createSuggestion': '修正提案の直す所を探す',
  'packages/core/src/usecases/suggestions.ts parse':
    '修正提案が文字だけの書き換えかを確かめる。段落だけを読む',
  'packages/core/src/usecases/relations.ts draftPlaces': '関係の根拠の文がある節を確かめる',
};

const CALL =
  /\bmarkdown\s*\.(?:render|textBlocks)\(|(?<!function )\b(?:headingsOf|previewMarkdown)\(/g;

/** ソースが変換を呼ぶ所の、いちばん外側の宣言の名前 */
const callersIn = (source: string): string[] =>
  [...source.matchAll(CALL)].map(({ index }) => {
    const before = source.slice(0, index);
    const names = [...before.matchAll(/^(?:export )?(?:async )?(?:function|const) (\w+)/gm)];
    return names.at(-1)?.[1] ?? '（宣言の外）';
  });

it('Markdown を変換するのは、決めた所だけ', () => {
  const root = join(import.meta.dirname, '..');
  const files = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--'].concat([
      'packages/core/src',
      'apps/api/src',
      'apps/worker/src',
    ]),
    { cwd: root, encoding: 'utf8' },
  )
    .split('\0')
    .filter((file) => /\.ts$/.test(file) && !/\.(?:test|bench)\.ts$|\/testing\//.test(file));
  const found = files.flatMap((file) =>
    callersIn(readFileSync(join(root, file), 'utf8')).map((name) => `${file} ${name}`),
  );
  expect(
    [...new Set(found)].sort(),
    '読むときと自動保存では変換せず、公開したときに保存した HTML（note_revisions.rendered_html）を使う。変換が要るなら、わけを CONVERSIONS に書く',
  ).toEqual(Object.keys(CONVERSIONS).sort());
});
