/**
 * 本番のイメージに入れる、使っている npm パッケージと、npm の外から写したもののライセンスの文書を標準出力に書く。
 * 画面はビルドで 1 つにまとまり、どちらの LICENSE も残らないため（deploy/Dockerfile が呼ぶ）。
 *
 *   node scripts/third-party-notices.mjs   pnpm install を済ませておくこと
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
// ... を付けないと、packages/* を通して使うパッケージが抜ける
const APPS = ['@knowledge/web...', '@knowledge/api...', '@knowledge/worker...'];
const RULE = `\n${'-'.repeat(80)}\n\n`;

/** packages の要素は { name, version, license, homepage, texts }。写したものに version はない。texts は LICENSE と NOTICE などの中身 */
export const formatNotices = (packages) => {
  const groups = new Map();
  for (const { name, version, license, homepage, texts } of packages) {
    const body = texts.map((text) => text.replaceAll('\r\n', '\n').trim()).join('\n\n');
    // 文書がなければ、ライセンスの名前と、文書を探せる場所を残す
    const label = `${[name, version].filter(Boolean).join('@')} (${license})${body || !homepage ? '' : ` ${homepage}`}`;
    groups.set(body, [...(groups.get(body) ?? []), label]);
  }
  const sections = Array.from(groups, ([body, labels]) => ({ body, labels: labels.sort() }))
    .sort((a, b) => (a.labels[0] < b.labels[0] ? -1 : 1))
    .map(
      ({ body, labels }) =>
        `${labels.join('\n')}\n\n${body || 'The package does not include a license text.'}\n`,
    );
  return ['This product includes the following third-party software.\n', ...sections].join(RULE);
};

const readTexts = (path) =>
  readdirSync(path, { withFileTypes: true })
    .filter((file) => file.isFile() && /^(licen[sc]e|copying|notice)/i.test(file.name))
    .map(({ name }) => name)
    .sort()
    .map((name) => readFileSync(join(path, name), 'utf8'));

if (import.meta.main) {
  const filters = APPS.flatMap((app) => ['--filter', app]);
  const listed = JSON.parse(
    execFileSync('pnpm', [...filters, 'licenses', 'list', '--prod', '--json'], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    }),
  );
  const packages = Object.values(listed)
    .flat()
    .flatMap(({ name, versions, license, homepage, paths }) =>
      paths.map((path, i) => ({
        name,
        version: versions[i],
        license,
        homepage,
        texts: readTexts(path),
      })),
    );
  // ソースに写したもの。写した所の隣に LICENSE.<名前> を置き、license-policy.json の others の text に書く（書き忘れはテストで落ちる）
  const { others } = JSON.parse(readFileSync(join(ROOT, 'license-policy.json'), 'utf8'));
  const copied = others
    .filter(({ text }) => text)
    .map(({ text, ...other }) => ({ ...other, texts: [readFileSync(join(ROOT, text), 'utf8')] }));
  process.stdout.write(formatNotices([...packages, ...copied]));
}
