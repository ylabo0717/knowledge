// 図のエディター draw.io（Apache License 2.0）のファイルを GitHub から取り、public/drawio/<版>/ に置く。
// 約 46 MB あるのでリポジトリには入れない（.gitignore）。pnpm dev と pnpm build の前に走り、いまの版がもうあれば何もしない。
// 版と中身のハッシュ値は drawio.json が決める。Dependabot は追わないので、直すべき脆弱性が出たら手で上げる（古い版への修正の取り込みはない）。
// 上げるときは、変更履歴を見て version を替え、pnpm --filter @knowledge/web assets の失敗に出る実際のハッシュ値を sha256 に写し、
// E2E テスト（図を描いて描き直す）を通す。公式の Docker イメージは、サーバー側の中継の機能に SSRF の脆弱性が出たことがあり、使わない
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 使うものだけ。サーバー・外部のサービスとの連携・ひな形・日本語と英語のほかの翻訳は入れない */
const FILES = [
  'index.html',
  'favicon.ico',
  'styles',
  'images',
  'img',
  'shapes',
  'stencils',
  'math4',
  'mxgraph/css',
  'mxgraph/images',
  'resources/dia.txt',
  'resources/dia_ja.txt',
  ...['bootstrap', 'main', 'PreConfig', 'PostConfig'].map((name) => `js/${name}.js`),
  ...['app', 'extensions', 'stencils', 'shapes-14-6-5', 'orgchart'].map(
    (name) => `js/${name}.min.js`,
  ),
];

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const { version, sha256 } = JSON.parse(readFileSync(join(web, 'drawio.json'), 'utf8'));
const root = join(web, 'public', 'drawio');
const target = join(root, version);

if (!existsSync(target)) {
  // 古い版と、途中で止まったときの残りを消してから取る
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  const work = mkdtempSync(join(root, '.work-'));
  try {
    await download(work);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function download(work) {
  const url = `https://codeload.github.com/jgraph/drawio/tar.gz/refs/tags/v${version}`;
  console.log(`図のエディターのファイルを取る: ${url}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} を取れませんでした（${response.status}）`);
  writeFileSync(join(work, 'source.tar.gz'), Buffer.from(await response.arrayBuffer()));
  const source = join(work, 'source');
  mkdirSync(source);
  // 絶対のパスを渡すと、Windows の tar がドライブの文字をホスト名と読むことがあるので、フォルダーを移って相対で渡す
  execFileSync('tar', ['-xzf', '../source.tar.gz', '--strip-components=1'], { cwd: source });

  const files = join(work, 'files');
  for (const file of FILES) {
    cpSync(join(source, 'src/main/webapp', file), join(files, file), { recursive: true });
  }
  // 再配布の条件（Apache License 2.0 の 4 条）
  cpSync(join(source, 'LICENSE'), join(files, 'LICENSE'));

  // GitHub が作り直すと圧縮の結果は変わりうるので、アーカイブではなく置くファイルの中身を照合する
  const actual = hashFiles(files);
  if (actual !== sha256) {
    throw new Error(`draw.io ${version} の中身が drawio.json の sha256 と違います: ${actual}`);
  }
  renameSync(files, target);
}

/** フォルダーの中のすべてのファイルの、名前と中身の SHA-256。リンクなどは中身を照合できないので、あれば失敗させる */
function hashFiles(dir) {
  const hash = createHash('sha256');
  const entries = readdirSync(dir, { recursive: true, withFileTypes: true });
  const other = entries.find((entry) => !entry.isFile() && !entry.isDirectory());
  if (other) throw new Error(`draw.io のファイルでもフォルダーでもないもの: ${other.name}`);
  const paths = entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .sort();
  for (const path of paths) {
    const content = createHash('sha256').update(readFileSync(join(dir, path)));
    hash.update(`${path}\0${content.digest('hex')}\n`);
  }
  return hash.digest('hex');
}
