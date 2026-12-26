#!/usr/bin/env node
// 動作の証拠のレポート（Markdown）を、プルリクエストの artifacts（Artifacts のタブ）に載せる。
//
//   node pr-artifact.mjs <PR の番号> <レポート.md> [artifact の名前]
//
// - Markdown を HTML に変え、相対パスで参照した画像を data: URI で埋め込んで、1 つの
//   embedded_html の artifact にする。HTML 1 つで完結するので、見る人は共有フォルダーも
//   検証の環境もいらない。
// - artifact は PR の head のコミットに結びつける（commit_oid）。同じ名前で載せ直すと、
//   新しい版として上書きされ、古い版も残る。
// - 名前を省くと「動作の証拠」。
// - 送る前に、トークン（knw_…）と Cookie のセッションの値を伏せる。
// - --dry-run を付けると送らずに HTML を標準出力に書く。
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const [prNumber, reportPath, name = '動作の証拠'] = args.filter((a) => a !== '--dry-run');
if (!/^\d+$/.test(prNumber ?? '') || !reportPath) {
  console.error(
    '使い方: node pr-artifact.mjs <PR の番号> <レポート.md> [artifact の名前] [--dry-run]',
  );
  process.exit(2);
}

// Markdown の変換は packages/markdown が依存しているものを借りる（リポジトリの直下からは見えないため）。
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const requireFromMarkdown = createRequire(join(root, 'packages/markdown/package.json'));
const load = (id) => import(pathToFileURL(requireFromMarkdown.resolve(id)).href);
const [{ unified }, remarkParse, remarkGfm, remarkRehype, rehypeStringify] = await Promise.all([
  load('unified'),
  ...['remark-parse', 'remark-gfm', 'remark-rehype', 'rehype-stringify'].map(
    async (id) => (await load(id)).default,
  ),
]);

const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

// 伏せる値。verify.sh の token・login が作る値、capture の request.txt に残るヘッダー
// （printf %q で空白が `\ ` になった形も）、トークンの発行（POST /me/tokens）の応答の secret。
const redact = (text) =>
  text
    .replace(/\bknw_[A-Za-z0-9_-]+/g, 'knw_***')
    .replace(/(authorization:(?:\\?\s)*Bearer(?:\\?\s)+)[^\s'"]+/gi, '$1***')
    .replace(/("secret"\s*:\s*")[^"]+/g, '$1***')
    .replace(/(__Host-knowledge-session=)[^;\s"']+/g, '$1***');

const reportDir = dirname(resolve(reportPath));
const markdown = redact(readFileSync(reportPath, 'utf8'));
const fragment = String(
  await unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeStringify, { allowDangerousHtml: true })
    .process(markdown),
);

const inlined = fragment.replace(/<img src="([^"]+)"/g, (whole, src) => {
  if (/^(https?:|data:)/.test(src)) return whole;
  const file = decodeURI(src);
  const mime = MIME[extname(file).toLowerCase()];
  if (!mime) throw new Error(`埋め込めない画像の形式: ${src}`);
  const bytes = readFileSync(isAbsolute(file) ? file : join(reportDir, file));
  return `<img src="data:${mime};base64,${bytes.toString('base64')}"`;
});

const html = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>${name}</title>
<style>
body { font-family: system-ui, sans-serif; line-height: 1.7; max-width: 960px; margin: 0 auto; padding: 16px; color: #1f2328; }
img { max-width: 100%; border: 1px solid #d0d7de; border-radius: 6px; }
pre { background: #f6f8fa; padding: 12px; border-radius: 6px; overflow-x: auto; font-size: 13px; line-height: 1.5; }
code { font-family: ui-monospace, monospace; }
table { border-collapse: collapse; }
th, td { border: 1px solid #d0d7de; padding: 4px 10px; }
details { margin: 8px 0; }
</style>
</head>
<body>
${inlined}
</body>
</html>
`;

if (dryRun) {
  // process.exit を呼ぶとパイプへの書き込みが途中で切れるので、分岐で終える。
  process.stdout.write(html);
} else {
  publish();
}

function publish() {
  const gh = (args, input) => execFileSync('gh', args, { encoding: 'utf8', input });
  // リポジトリは gh に決めさせる（{owner}/{repo} は gh repo set-default と upstream を優先して解決する）。
  const repo = '{owner}/{repo}';
  const headSha = gh(['api', `repos/${repo}/pulls/${prNumber}`, '--jq', '.head.sha']).trim();
  // 応答は本文（HTML）をそのまま含み、execFileSync の出力の上限を超えるので、名前と番号だけを取る。
  const [savedName, number] = gh(
    [
      'api',
      '-X',
      'PUT',
      `repos/${repo}/pulls/${prNumber}/artifacts/${encodeURIComponent(name)}`,
      '--input',
      '-',
      '--jq',
      '[.name, .number] | @tsv',
    ],
    JSON.stringify({ type: 'embedded_html', body: html, commit_oid: headSha }),
  )
    .trim()
    .split('\t');
  console.log(
    `[pr-artifact] PR #${prNumber} の「${savedName}」（#${number}、${Math.round(Buffer.byteLength(html) / 1024)} KB）を ${headSha.slice(0, 7)} に載せた`,
  );
}
