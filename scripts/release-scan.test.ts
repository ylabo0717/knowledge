import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { fixable, imagesOf, isOwn, summarize, verifiedImages } from './release-scan.mjs';

const vulnerability = (Severity: string, FixedVersion?: string) => ({
  VulnerabilityID: 'CVE-2026-1',
  PkgName: 'tar',
  InstalledVersion: '1.0',
  Severity,
  ...(FixedVersion && { FixedVersion }),
});

it('compose.yaml のイメージを、重ねずにすべて調べる', () => {
  const compose = readFileSync(new URL('../deploy/compose.yaml', import.meta.url), 'utf8');
  const images = imagesOf(compose);
  // api は migrate と api、worker は reader と worker の 2 か所で使う
  const own = images.filter(isOwn).map((image) => image.split(/[/:]/)[2]);
  expect(own.toSorted()).toEqual([
    'knowledge-api',
    'knowledge-postgres',
    'knowledge-web',
    'knowledge-worker',
  ]);
  expect(images.map((image) => image.split(':')[0])).toContain('caddy');
});

it('登録した候補と照合してから検査する。重複する参照は一つにまとめる', () => {
  const image = 'ghcr.io/ylabo0717/knowledge-api:1.2.0@sha256:a';
  const compose = `  image: ${image}\n  image: caddy:2@sha256:c\n  image: ${image}\n`;
  expect(verifiedImages(compose, image)).toEqual([image, 'caddy:2@sha256:c']);
  expect(() => verifiedImages(compose, image.replace('sha256:a', 'sha256:other'))).toThrow();
  expect(() => verifiedImages(compose, '')).toThrow();
  expect(() => verifiedImages('', image)).toThrow();
});

it('中の部品に修正版がある重大な脆弱性だけを数える', () => {
  const critical = vulnerability('CRITICAL', '1.1');
  const high = vulnerability('HIGH', '1.1');
  const report = {
    Results: [
      { Target: 'debian', Vulnerabilities: [critical, vulnerability('CRITICAL')] },
      { Target: 'Node.js', Vulnerabilities: [high, vulnerability('MEDIUM', '1.1')] },
      { Target: 'usr/local/bin/gosu', Vulnerabilities: [critical] },
      { Target: '脆弱性のないもの' },
    ],
  };
  expect(fixable(report)).toEqual([critical, high]);
  // 中身のないイメージ（scratch から作ったもの）の結果には Results がない
  expect(fixable({})).toEqual([]);
});

it('まとめには、すべてのイメージの数と、knowledge のイメージで直すものを並べる', () => {
  const found = [vulnerability('HIGH', '1.1')];
  expect(
    summarize([
      { image: 'ghcr.io/ylabo0717/knowledge-api:1.2.0@sha256:a', found },
      { image: 'caddy:2@sha256:b', found },
    ]),
  ).toBe(`| イメージ | 中の部品に修正版がある重大な脆弱性 |
| --- | --- |
| ghcr.io/ylabo0717/knowledge-api:1.2.0 | 1 |
| caddy:2 | 1 |

knowledge 以外のイメージの件数は、配布元が部品を更新したバージョンを出していれば、それに上げると減る。出していなければ、こちらでは減らせない。

直すもの:

- ghcr.io/ylabo0717/knowledge-api:1.2.0: tar 1.0 → 1.1（HIGH、CVE-2026-1）`);
});
