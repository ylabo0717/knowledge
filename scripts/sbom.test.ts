import { describe, expect, it } from 'vitest';
import {
  checkLicenses,
  imageComponents,
  licenseText,
  otherComponents,
  report,
  toLicenses,
} from './sbom.mjs';

const library = (name: string, license: string, over: object = {}) => ({
  type: 'library',
  name,
  version: '1.0.0',
  licenses: toLicenses(license),
  purl: `pkg:npm/${name}@1.0.0`,
  ...over,
});

const policy = (over: object = {}) => ({
  allow: ['MIT', 'Apache-2.0'],
  exceptions: [],
  images: {},
  others: [],
  ...over,
});

const violated = (components: object[], over: object = {}) =>
  checkLicenses(components, policy(over)).violations.map(({ name }) => name);

const DIGEST = 'a'.repeat(64);
const compose = (text: string, dev = false) => ({ path: 'compose.yaml', text, dev });

describe('npm が返すライセンスの書き方', () => {
  it('SPDX の識別子・式・それ以外の文字列を、CycloneDX の別々の形で書く', () => {
    expect(toLicenses('MIT')).toEqual([{ license: { id: 'MIT' } }]);
    expect(toLicenses('(MIT OR CC0-1.0)')).toEqual([{ expression: '(MIT OR CC0-1.0)' }]);
    expect(toLicenses('SEE LICENSE IN LICENSE.md')).toEqual([
      { license: { name: 'SEE LICENSE IN LICENSE.md' } },
    ]);
  });

  it('古い書き方（オブジェクトと配列）も読み、何も書いていなければ Unknown にする', () => {
    expect(licenseText({ license: 'MIT' })).toBe('MIT');
    expect(licenseText({ license: { type: 'MIT', url: 'https://example.com' } })).toBe('MIT');
    expect(licenseText({ licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] })).toBe(
      '(MIT OR Apache-2.0)',
    );
    expect(licenseText({})).toBe('Unknown');
  });
});

describe('ライセンスの検査', () => {
  it('OR はどれか 1 つ、AND はすべてが許可されていれば通す', () => {
    expect(
      violated([
        library('either', 'MIT OR GPL-3.0-only'),
        library('both-allowed', 'MIT AND Apache-2.0'),
        library('both', 'MIT AND GPL-3.0-only'),
        library('none', 'GPL-3.0-only'),
      ]),
    ).toEqual(['both@1.0.0', 'none@1.0.0']);
  });

  it('版のないものは、名前だけで知らせる', () => {
    expect(violated([library('icons', 'GPL-3.0-only', { version: undefined })])).toEqual(['icons']);
  });

  it('例外は、書いたパッケージの、書いたライセンスだけを通す', () => {
    const exceptions = [{ package: '@scope/a', allow: ['MPL-2.0'], reason: '理由' }];
    expect(
      violated(
        [
          library('a', 'MPL-2.0', { group: '@scope' }),
          library('a', 'GPL-3.0-only', { group: '@scope', version: '2.0.0' }),
          library('a', 'MPL-2.0'),
          library('a-more', 'MPL-2.0', { group: '@scope' }),
        ],
        { exceptions },
      ),
    ).toEqual(['@scope/a@2.0.0', 'a@1.0.0', '@scope/a-more@1.0.0']);
  });

  it('末尾が * の例外は、その前の部分で始まる名前に当たる', () => {
    const exceptions = [{ package: '@img/sharp-*', allow: ['LGPL-3.0-or-later'], reason: '理由' }];
    expect(
      violated(
        [
          library('sharp-linux', 'LGPL-3.0-or-later', { group: '@img' }),
          library('sharp-win32', 'Apache-2.0 AND LGPL-3.0-or-later', { group: '@img' }),
          library('other', 'LGPL-3.0-or-later', { group: '@img' }),
        ],
        { exceptions },
      ),
    ).toEqual(['@img/other@1.0.0']);
  });

  it('SPDX でない・分からないライセンスは違反にし、確かめたものは同じ文字列を例外に書いて通す', () => {
    const components = [library('unknown', 'Unknown'), library('text', 'SEE LICENSE IN LICENSE')];
    expect(violated(components)).toEqual(['unknown@1.0.0', 'text@1.0.0']);
    const exceptions = [{ package: 'text', allow: ['SEE LICENSE IN LICENSE'], reason: '理由' }];
    expect(violated(components, { exceptions })).toEqual(['unknown@1.0.0']);
  });

  it('要らなくなった例外と、使っていないイメージの記載を違反にする', () => {
    const exceptions = [
      { package: 'gone', allow: ['MPL-2.0'], reason: '理由' },
      { package: 'now-mit', allow: ['MPL-2.0'], reason: '理由' },
    ];
    expect(violated([library('now-mit', 'MIT')], { exceptions, images: { gone: 'MIT' } })).toEqual([
      'gone',
      'now-mit',
      'gone',
    ]);
  });
});

describe('コンテナイメージ', () => {
  it('版とダイジェストを読み、レジストリーに合わせた purl を付ける。同じイメージは 1 つにまとめる', () => {
    const { components, violations } = imageComponents(
      [
        compose(`
          image: caddy:2.1@sha256:${DIGEST}
          image: grafana/grafana:13.4@sha256:${DIGEST}
          image: knowledge-api`),
        {
          path: 'README.md',
          text: `ghcr.io/org/tei:cpu-1@sha256:${DIGEST} \\\ncaddy:2.1@sha256:${DIGEST}`,
          dev: false,
        },
      ],
      { caddy: 'Apache-2.0', 'grafana/grafana': 'AGPL-3.0-only', 'ghcr.io/org/tei': 'Apache-2.0' },
    );
    expect(violations).toEqual([]);
    expect(components.map(({ name, version, purl }) => [name, version, purl])).toEqual([
      ['caddy', '2.1', 'pkg:docker/caddy@2.1'],
      ['grafana/grafana', '13.4', 'pkg:docker/grafana/grafana@13.4'],
      ['ghcr.io/org/tei', 'cpu-1', 'pkg:docker/org/tei@cpu-1?repository_url=ghcr.io'],
    ]);
    expect(components[0]).toMatchObject({
      type: 'container',
      hashes: [{ alg: 'SHA-256', content: DIGEST }],
      licenses: [{ license: { id: 'Apache-2.0' } }],
    });
  });

  it('開発用のファイルだけにあるイメージは、開発だけで使うものにする', () => {
    const { components } = imageComponents(
      [
        compose(`image: both:1@sha256:${DIGEST}\nimage: mail:1@sha256:${DIGEST}`, true),
        compose(`image: both:1@sha256:${DIGEST}`),
      ],
      {},
    );
    expect(components.map(({ name, scope }) => [name, scope])).toEqual([
      ['both', undefined],
      ['mail', 'excluded'],
    ]);
  });

  it('ライセンスを書いていないイメージは違反にする', () => {
    const { components } = imageComponents([compose(`image: new:1@sha256:${DIGEST}`)], {});
    expect(violated(components)).toEqual(['new@1']);
  });

  it('ダイジェストのないイメージは違反にする。自分で作るイメージとビルドの途中の段は除く', () => {
    const { violations } = imageComponents(
      [
        compose(
          `image: redis:8\nimage: "caddy"\nimage: knowledge-web\nimage: ghcr.io/ylabo0717/knowledge-web:dev`,
        ),
        {
          path: 'Dockerfile',
          text: `FROM node:26@sha256:${DIGEST} AS base\nFROM base AS api\nFROM --platform=linux/amd64 debian:13`,
          dev: false,
        },
        { path: 'README.md', text: '\nFROM notes', dev: false },
      ],
      {},
    );
    expect(violations.map(({ name }) => name)).toEqual(['redis:8', 'caddy', 'debian:13']);
  });
});

describe('npm でもイメージでもないもの', () => {
  const other = {
    name: 'tool',
    type: 'application',
    license: 'Apache-2.0',
    file: 'tool.json',
    pattern: '"version": "([^"]+)"',
    purl: 'pkg:github/org/tool@v{version}',
  };

  it('版は、方針のファイルに書かれた場所から読む', () => {
    const { components, violations } = otherComponents([other], {
      'tool.json': '{ "version": "1.2.3" }',
    });
    expect(violations).toEqual([]);
    expect(components).toMatchObject([
      { name: 'tool', version: '1.2.3', purl: 'pkg:github/org/tool@v1.2.3' },
    ]);
  });

  it('file のないものは、版を付けずに載せる', () => {
    const icons = { name: 'icons', type: 'data', license: 'ISC', purl: 'pkg:github/org/icons' };
    const { components, violations } = otherComponents([icons], {});
    expect(violations).toEqual([]);
    expect(components).toEqual([
      expect.objectContaining({ name: 'icons', purl: 'pkg:github/org/icons' }),
    ]);
    expect(components[0]).not.toHaveProperty('version');
  });

  it('版を読めなければ違反にする', () => {
    const { violations } = otherComponents([other], { 'tool.json': '{}' });
    expect(violations.map(({ name }) => name)).toEqual(['tool']);
  });
});

describe('レポート', () => {
  const exceptions = [{ package: 'font-*', allow: ['OFL-1.1'], reason: '書体を変えずに配る' }];
  const components = [
    library('a', 'MIT'),
    library('b', 'MIT', { scope: 'excluded' }),
    library('font-a', 'OFL-1.1'),
    library('font-b', 'OFL-1.1'),
    library('mail', 'MIT', { type: 'container', scope: 'excluded' }),
  ];
  const text = (list: object[]) => report(list, checkLicenses(list, policy({ exceptions })));

  it('種類ごとの数、ライセンスごとの数、例外の理由と当たった数を出す', () => {
    const output = text(components);
    expect(output).toContain('違反はありません');
    expect(output).toContain('| npm パッケージ | 3 | 1 |');
    expect(output).toContain('| コンテナイメージ | 0 | 1 |');
    expect(output).toContain('| MIT | 1 | 2 |');
    expect(output).toContain('| `font-*` | OFL-1.1 | 2 | 書体を変えずに配る |');
  });

  it('違反の名前・版・ライセンスと、することを出す', () => {
    const output = text([...components, library('bad', 'GPL-3.0-only')]);
    expect(output).toContain('違反が 1 件あります');
    expect(output).toMatch(/\| `bad@1\.0\.0` \| GPL-3\.0-only \| .+license-policy\.json.+ \|/);
  });
});
