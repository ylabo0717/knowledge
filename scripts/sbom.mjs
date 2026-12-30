/**
 * 使っているソフトウェアの一覧（SBOM、CycloneDX 1.7）を sbom.cdx.json に書き、
 * 使ってよいライセンス（license-policy.json）だけかを調べる。違反があれば終了コード 1 で終わる。
 * 標準出力には、人が読むための Markdown を出す。
 *
 *   pnpm run sbom   pnpm install を済ませておくこと。npm のレジストリーに問い合わせる
 *
 * コンテナイメージのライセンスは、その主なソフトウェアのもの。イメージに入っている OS のパッケージは調べない。
 */
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import satisfies from 'spdx-satisfies';

const ROOT = join(import.meta.dirname, '..');
const OUTPUT = 'sbom.cdx.json';
const POLICY = 'license-policy.json';

/**
 * SBOM を作る pnpm の組み込みのコマンドは 11 からある。リポジトリの pnpm が 11 以上になったら、dlx をやめてそのまま呼ぶ。
 * 11 以上の pnpm sbom は組み込みのコマンドを指すので、このスクリプトは pnpm run sbom で動かす
 */
const SBOM_PNPM = 'pnpm@11.29.1';

/** イメージの名前が書いてあるファイル。dev は、開発だけで使うもの */
const IMAGE_FILES = [
  { path: 'docker-compose.yml', dev: true },
  { path: 'deploy/compose.yaml', dev: false },
  { path: 'deploy/monitoring/compose.yaml', dev: false },
  { path: 'deploy/Dockerfile', dev: false },
  { path: 'docker/postgres/Dockerfile', dev: false },
  { path: 'deploy/README.md', dev: false },
  { path: 'deploy/README.en.md', dev: false },
];

/** package.json のライセンス。古い書き方（オブジェクトと配列）も読む。書いていなければ、pnpm と同じ Unknown */
export const licenseText = ({ license, licenses }) => {
  const value = license ?? licenses;
  if (Array.isArray(value)) return `(${value.map((one) => one.type ?? one).join(' OR ')})`;
  return value?.type ?? value ?? 'Unknown';
};

const isSpdx = (text) => {
  try {
    satisfies(text, ['MIT']);
    return true;
  } catch {
    return false;
  }
};

/** ライセンスの文字列を CycloneDX の形にする */
export const toLicenses = (text) => {
  if (!isSpdx(text)) return [{ license: { name: text } }];
  // 独自の識別子（LicenseRef-）と「以降の版」の + は、id に書ける一覧にない
  const isId = /^[\w.-]+$/.test(text) && !text.startsWith('LicenseRef-');
  return [isId ? { license: { id: text } } : { expression: text }];
};

const licenseOf = ({ licenses: [{ license, expression }] }) =>
  expression ?? license.id ?? license.name;
const nameOf = ({ group, name }) => (group ? `${group}/${name}` : name);
const label = (component) => [nameOf(component), component.version].filter(Boolean).join('@');
const isDev = ({ scope }) => scope === 'excluded';

const imagePurl = (name, tag) => {
  const [registry, ...rest] = name.split('/');
  // 先頭に . か : があればレジストリーの名前。なければ Docker Hub のイメージ
  return rest.length > 0 && /[.:]/.test(registry)
    ? `pkg:docker/${rest.join('/')}@${tag}?repository_url=${registry}`
    : `pkg:docker/${name}@${tag}`;
};

/** compose の image: と Dockerfile の FROM のうち、ダイジェストで固定していないもの */
const unpinnedImages = (text) => {
  const stages = Array.from(text.matchAll(/^FROM .+ AS (\S+)/gim), ([, stage]) => stage);
  return Array.from(
    text.matchAll(/^\s*(?:image:|FROM(?:\s+--\S+)*)\s+["']?([^\s"']+)/gm),
    ([, image]) => image,
  ).filter(
    (image) =>
      !/:[\w.-]+@sha256:[0-9a-f]{64}$/.test(image) &&
      !/^(ghcr\.io\/ylabo0717\/)?knowledge-/.test(image) &&
      !stages.includes(image),
  );
};

/** ファイルに書かれたコンテナイメージ。files の要素は { path, text, dev }、licenses は名前からライセンスを引く表 */
export const imageComponents = (files, licenses) => {
  const components = new Map();
  const violations = [];
  for (const { path, text, dev } of files) {
    for (const [ref, name, tag, digest] of text.matchAll(
      /([\w./:-]+):([\w.-]+)@sha256:([0-9a-f]{64})/g,
    )) {
      if (components.has(ref) && (dev || !isDev(components.get(ref)))) continue;
      components.set(ref, {
        type: 'container',
        'bom-ref': ref,
        name,
        version: tag,
        ...(dev && { scope: 'excluded' }),
        hashes: [{ alg: 'SHA-256', content: digest }],
        licenses: toLicenses(licenses[name] ?? 'Unknown'),
        purl: imagePurl(name, tag),
      });
    }
    // 文書の中の文章は、イメージの指定と見分けられない
    if (path.endsWith('.md')) continue;
    for (const image of unpinnedImages(text)) {
      violations.push({
        name: image,
        license: '不明',
        todo: `${path} のイメージを「名前:タグ@sha256:ダイジェスト」で固定する`,
      });
    }
  }
  return { components: [...components.values()], violations };
};

/**
 * npm でもイメージでもないもの。others は方針のファイルの others、texts はファイルのパスから中身を引く表。
 * file と pattern のないものは、少しずつ写していて版が 1 つに決まらないもの
 */
export const otherComponents = (others, texts) => {
  const components = [];
  const violations = [];
  for (const { name, type, license, file, pattern, purl } of others) {
    const version = file && texts[file].match(new RegExp(pattern))?.[1];
    if (file && !version) {
      violations.push({
        name,
        license,
        todo: `${file} から版を読めない。${POLICY} の others の file と pattern を直す。使わなくなったなら消す`,
      });
      continue;
    }
    const versioned = purl.replace('{version}', version);
    components.push({
      type,
      'bom-ref': versioned,
      name,
      ...(version && { version }),
      licenses: toLicenses(license),
      purl: versioned,
    });
  }
  return { components, violations };
};

const isAllowed = (license, allow) =>
  // SPDX でないライセンスは、同じ文字列が書かれているときだけ通す
  allow.includes(license) || (isSpdx(license) && satisfies(license, allow.filter(isSpdx)));

const matches = (pattern, name) =>
  pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern;

const advice = (component) => {
  if (component.type === 'container' && licenseOf(component) === 'Unknown') {
    return `上流のリポジトリでライセンスを確かめ、${POLICY} の images に足す`;
  }
  if (!isSpdx(licenseOf(component))) {
    return `配布物の LICENSE を読む。使ってよければ、左の文字列のまま ${POLICY} の exceptions に理由と一緒に足す`;
  }
  return `別のものに替える。使ってよいと確かめたら、${POLICY} の exceptions に理由と一緒に足す`;
};

/** ライセンスを方針と照らし合わせる。exceptions には、その例外がないと通らないものの数を付けて返す */
export const checkLicenses = (components, { allow, exceptions, images }) => {
  const counted = exceptions.map((exception) => ({ ...exception, count: 0 }));
  const violations = [];
  for (const component of components) {
    const license = licenseOf(component);
    if (isAllowed(license, allow)) continue;
    const exception = counted.find((one) => matches(one.package, nameOf(component)));
    if (exception) exception.count += 1;
    if (exception && isAllowed(license, [...allow, ...exception.allow])) continue;
    violations.push({ name: label(component), license, todo: advice(component) });
  }
  for (const { package: name, allow: extra, count } of counted) {
    if (count > 0) continue;
    violations.push({
      name,
      license: extra.join(', '),
      todo: `この例外が要るものはもうない。${POLICY} の exceptions から消す`,
    });
  }
  const used = new Set(components.filter(({ type }) => type === 'container').map(nameOf));
  for (const [name, license] of Object.entries(images)) {
    if (used.has(name)) continue;
    violations.push({
      name,
      license,
      todo: `このイメージはもう使っていない。${POLICY} の images から消す`,
    });
  }
  return { violations, exceptions: counted };
};

const row = (...cells) => `| ${cells.join(' | ')} |`;
const counts = (components) => [
  components.filter((component) => !isDev(component)).length,
  components.filter(isDev).length,
];

const kindOf = ({ type, purl }) => {
  if (type === 'container') return 'コンテナイメージ';
  return purl?.startsWith('pkg:npm/') ? 'npm パッケージ' : 'その他';
};

/** 人が読むための Markdown。GitHub Actions の実行の画面にも出す */
export const report = (components, { violations, exceptions }) => {
  const byLicense = Object.entries(Object.groupBy(components, licenseOf)).toSorted(
    ([, a], [, b]) => b.length - a.length,
  );
  const byKind = Object.groupBy(components, kindOf);
  return [
    '## 使っているソフトウェアとライセンス',
    '',
    ...(violations.length === 0
      ? ['違反はありません。']
      : [
          `**違反が ${violations.length} 件あります。**`,
          '',
          row('名前', 'ライセンス', 'すること'),
          row('---', '---', '---'),
          ...violations.map(({ name, license, todo }) => row(`\`${name}\``, license, todo)),
        ]),
    '',
    row('種類', '本番で使う', '開発だけ'),
    row('---', '---:', '---:'),
    ...['npm パッケージ', 'コンテナイメージ', 'その他'].map((kind) =>
      row(kind, ...counts(byKind[kind] ?? [])),
    ),
    '',
    'npm パッケージの数には、ほかの OS や CPU のためのものも含みます。',
    '',
    row('ライセンス', '本番で使う', '開発だけ'),
    row('---', '---:', '---:'),
    ...byLicense.map(([license, list]) => row(license, ...counts(list))),
    '',
    '### 例外として認めているもの',
    '',
    row('名前', 'ライセンス', '数', '理由'),
    row('---', '---', '---:', '---'),
    ...exceptions.map(({ package: name, allow, count, reason }) =>
      row(`\`${name}\``, allow.join(', '), count, reason),
    ),
  ].join('\n');
};

const pnpm = async (args, env = {}) => {
  const { stdout } = await promisify(execFile)('pnpm', args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    maxBuffer: 256 * 1024 * 1024,
  });
  return stdout;
};

/** レジストリーが一時的に返すエラーで検査を落とさないよう、2 回まで読み直す */
const fetchJson = async (url, retries = 2) => {
  const response = await fetch(url).catch((error) => ({ ok: false, status: error.cause ?? error }));
  if (response.ok) return response.json();
  if (retries === 0) throw new Error(`${url} を読めませんでした（${response.status}）`);
  return fetchJson(url, retries - 1);
};

const read = (path) => readFile(join(ROOT, path), 'utf8');

/** npm パッケージの SBOM。ライセンスはまだ入っていない */
const fetchNpmSbom = async () => {
  await pnpm(
    [
      ...['dlx', SBOM_PNPM, 'sbom', '--sbom-format', 'cyclonedx', '--sbom-type', 'application'],
      // すべての OS と CPU のパッケージを載せ、走らせた機械で結果が変わらないようにする
      '--lockfile-only',
      ...['--sbom-authors', 'knowledge maintainers', '--out', OUTPUT],
    ],
    // これがないと、package.json の packageManager に合わせて pnpm 10 に切り替わる
    { pnpm_config_manage_package_manager_versions: 'false', pnpm_config_pm_on_fail: 'ignore' },
  );
  return JSON.parse(await read(OUTPUT));
};

/** npm パッケージにライセンスを付ける。ほかの OS や CPU のもので、手元に入っていなければレジストリーで調べる */
const addNpmLicenses = async (components) => {
  const installed = new Map(
    Object.values(JSON.parse(await pnpm(['licenses', 'list', '--json'])))
      .flat()
      .flatMap(({ name, versions, license }) =>
        versions.map((version) => [`${name}@${version}`, license]),
      ),
  );
  const fetchLicense = async (component) =>
    licenseText(
      await fetchJson(`https://registry.npmjs.org/${nameOf(component)}/${component.version}`),
    );
  const queue = [...components];
  const load = async () => {
    for (let component = queue.pop(); component; component = queue.pop()) {
      const license = installed.get(label(component)) ?? (await fetchLicense(component));
      component.licenses = toLicenses(license);
    }
  };
  // 並べて読む数は、レジストリーに負担をかけないよう抑える
  await Promise.all(Array.from({ length: 16 }, load));
};

if (import.meta.main) {
  const policy = JSON.parse(await read(POLICY));
  const sbom = await fetchNpmSbom();
  await addNpmLicenses(sbom.components);

  const images = imageComponents(
    await Promise.all(IMAGE_FILES.map(async (file) => ({ ...file, text: await read(file.path) }))),
    policy.images,
  );
  const others = otherComponents(
    policy.others,
    Object.fromEntries(
      await Promise.all(
        policy.others
          .flatMap(({ file }) => file ?? [])
          .map(async (file) => [file, await read(file)]),
      ),
    ),
  );
  const added = [...images.components, ...others.components];
  sbom.components.push(...added);
  const rootRef = sbom.metadata.component['bom-ref'];
  sbom.dependencies
    .find(({ ref }) => ref === rootRef)
    .dependsOn.push(...added.map((component) => component['bom-ref']));
  sbom.dependencies.push(...added.map((component) => ({ ref: component['bom-ref'] })));
  await writeFile(join(ROOT, OUTPUT), `${JSON.stringify(sbom, null, 2)}\n`);

  const { violations, exceptions } = checkLicenses(sbom.components, policy);
  const all = [...violations, ...images.violations, ...others.violations];
  console.log(report(sbom.components, { violations: all, exceptions }));
  if (all.length > 0) process.exitCode = 1;
}
