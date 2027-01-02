/**
 * knowledge-<version>.tar.gz に指定されたコンテナイメージの脆弱性を、OS パッケージも含めて検査する。
 * knowledge のイメージに、中の部品に修正版がある重大な脆弱性が残っていれば、リリースを停止する。
 * ほかの製品のイメージはここでは修正できず、更新時に Dependabot が通知するため、検査結果の記録にとどめる。
 *
 *   node scripts/release-scan.mjs knowledge-<version>.tar.gz <output-dir> "$CANDIDATES"
 *
 * 結果は、イメージごとの脆弱性とパッケージの一覧（*.trivy.json）と、knowledge のイメージの SBOM（*.cdx.json）。まとめは標準出力に書く。
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** 脆弱性データベースは実行ごとに更新するため、毎回 Trivy をアップグレードする必要はない */
const TRIVY =
  'aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36';

/** gosu は起動のときに postgres のユーザーへ切り替えるだけで、外からの入力を読まない。Go の標準ライブラリの脆弱性が数多く出るが、当てはまらない */
const NOT_AFFECTED = ['usr/local/bin/gosu'];

/** compose.yaml の中のイメージ */
export const imagesOf = (compose) => [
  ...new Set(Array.from(compose.matchAll(/^\s+image: (\S+)$/gm), ([, image]) => image)),
];

export const isOwn = (image) => image.startsWith('ghcr.io/ylabo0717/');

/** イメージ名、バージョン、ダイジェストが候補の登録時の記録と一致しない場合はレジストリーに接続しない */
export const verifiedImages = (compose, candidates) => {
  const images = imagesOf(compose);
  if (!candidates || images.filter(isOwn).sort().join('\n') !== candidates)
    throw new Error('配布物のイメージが登録した候補と違う');
  return images;
};

/** 中の部品（OS や言語のパッケージ）に修正版がある重大な脆弱性。イメージの新しいバージョンがあるとは限らない */
export const fixable = (report) =>
  (report.Results ?? [])
    .filter(({ Target }) => !NOT_AFFECTED.includes(Target))
    .flatMap(({ Vulnerabilities }) => Vulnerabilities ?? [])
    .filter(({ Severity, FixedVersion }) => /^(HIGH|CRITICAL)$/.test(Severity) && FixedVersion);

/** リリースの画面に出すまとめ。脆弱性は、直しが要る knowledge のイメージの分だけを並べる */
export const summarize = (results) => {
  const rows = results.map(({ image, found }) => `| ${image.split('@')[0]} | ${found.length} |`);
  const todo = results
    .filter(({ image }) => isOwn(image))
    .flatMap(({ image, found }) =>
      found.map(
        (v) =>
          `- ${image.split('@')[0]}: ${v.PkgName} ${v.InstalledVersion} → ${v.FixedVersion}（${v.Severity}、${v.VulnerabilityID}）`,
      ),
    );
  return [
    '| イメージ | 中の部品に修正版がある重大な脆弱性 |',
    '| --- | --- |',
    ...rows,
    '',
    'knowledge 以外のイメージの件数は、配布元が部品を更新したバージョンを出していれば、それに上げると減る。出していなければ、こちらでは減らせない。',
    ...(todo.length > 0 ? ['', '直すもの:', '', ...todo] : []),
  ].join('\n');
};

if (import.meta.main) {
  const [bundle, out, candidates] = process.argv.slice(2);
  if (!out) throw new Error('配布物と、結果を置くフォルダーを渡す');
  mkdirSync(out, { recursive: true });
  const composeFiles = execFileSync('tar', ['-xOzf', bundle, '--wildcards', '*/compose.yaml'], {
    encoding: 'utf8',
  });
  const images = verifiedImages(composeFiles, candidates);
  const trivy = (args, options = []) =>
    execFileSync(
      'docker',
      [
        ...['run', '--rm', ...options],
        ...['-v', 'knowledge-trivy:/root/.cache', '-v', `${resolve(out)}:/out`],
        ...[TRIVY, ...args, '--quiet'],
      ],
      { stdio: 'inherit' },
    );
  // GitHub のトークンを渡して調べる前に取っておく。いっしょに取ると、脆弱性の一覧を配るレジストリーにもトークンが送られる
  trivy(['image', '--download-db-only']);
  const results = images.map((image) => {
    const [, name] = image.match(/([^/:]+):[^/]+$/) ?? [];
    const report = `${name}.trivy.json`;
    const scan =
      'image --skip-db-update --image-src remote --scanners vuln --list-all-pkgs --timeout 10m --format json';
    trivy(
      [...scan.split(' '), '--output', `/out/${report}`, image],
      // GitHub のトークンを、ほかのレジストリーに送らない
      isOwn(image) ? ['-e', 'TRIVY_USERNAME', '-e', 'TRIVY_PASSWORD'] : [],
    );
    if (isOwn(image)) {
      trivy([
        'convert',
        '--format',
        'cyclonedx',
        '--output',
        `/out/${name}.cdx.json`,
        `/out/${report}`,
      ]);
    }
    return { image, found: fixable(JSON.parse(readFileSync(join(out, report), 'utf8'))) };
  });
  const summary = summarize(results);
  writeFileSync(join(out, 'summary.md'), `${summary}\n`);
  console.log(summary);
  if (results.some(({ image, found }) => isOwn(image) && found.length > 0)) process.exitCode = 1;
}
