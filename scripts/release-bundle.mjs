/**
 * 本番サーバーで必要な deploy/ のファイルだけを knowledge-<version>.tar.gz にまとめる。
 * compose.yaml のイメージはバージョンとダイジェストで固定する。タグの参照先が変わっても同じイメージを取得できる。
 *
 *   node scripts/release-bundle.mjs <version> <metadata.json> <output-dir>
 *
 * メタデータには docker buildx bake --metadata-file の出力を使う。配布するファイルは作業ツリーではなく HEAD のコミットから取得する。
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
/** イメージを作るときだけ使うファイル */
const BUILD_FILES = ['Dockerfile', 'docker-bake.hcl'];

/** compose.yaml の knowledge のイメージをバージョンとダイジェストで固定する */
export const pinImages = (compose, version, metadata) =>
  compose.replace(/(ghcr\.io\/ylabo0717\/knowledge-(\w+)):dev$/gm, (_, image, target) => {
    const digest = metadata[target]?.['containerimage.digest'];
    if (typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(digest))
      throw new Error(`${image} のダイジェストがないか、形式が正しくない`);
    return `${image}:${version}@${digest}`;
  });

/** 配布物に含まれない deploy/ 外のファイルへのリンクを、同じバージョンの GitHub の URL に変更する */
export const linkToRepository = (markdown, version) =>
  markdown.replaceAll('](../', `](https://github.com/ylabo0717/knowledge/blob/v${version}/`);

if (import.meta.main) {
  const [version, metadataFile, outDir] = process.argv.slice(2);
  if (!outDir)
    throw new Error('バージョン番号、メタデータファイル、出力先ディレクトリを指定してください');
  const metadata = JSON.parse(readFileSync(metadataFile, 'utf8'));
  const name = `knowledge-${version}`;
  const output = join(resolve(outDir), `${name}.tar.gz`);
  const work = mkdtempSync(join(tmpdir(), 'knowledge-release-'));
  try {
    const archive = execFileSync(
      'git',
      ['archive', `--prefix=${name}/`, 'HEAD:deploy', '.', ...BUILD_FILES.map((f) => `:!${f}`)],
      { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 },
    );
    execFileSync('tar', ['-x', '-C', work], { input: archive });
    // 配布物だけを受け取った人にも、ライセンスと免責が届くようにする
    for (const file of ['LICENSE', 'NOTICE']) {
      writeFileSync(
        join(work, name, file),
        execFileSync('git', ['show', `HEAD:${file}`], { cwd: ROOT }),
      );
    }
    const rewrite = (file, change) => {
      const path = join(work, name, file);
      writeFileSync(path, change(readFileSync(path, 'utf8')));
    };
    rewrite('compose.yaml', (text) => pinImages(text, version, metadata));
    rewrite('README.md', (text) => linkToRepository(text, version));
    execFileSync('tar', ['-czf', output, '--owner=0', '--group=0', '-C', work, name]);
  } finally {
    rmSync(work, { recursive: true });
  }
  console.log(output);
}
