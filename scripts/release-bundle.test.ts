import { describe, expect, it } from 'vitest';
import { linkToRepository, pinImages } from './release-bundle.mjs';

const digest = (char: string) => `sha256:${char.repeat(64)}`;
const metadata = {
  api: { 'containerimage.digest': digest('a') },
  web: { 'containerimage.digest': digest('b') },
};
const compose = `services:
  migrate:
    image: ghcr.io/ylabo0717/knowledge-api:dev
  api:
    image: ghcr.io/ylabo0717/knowledge-api:dev
  web:
    image: ghcr.io/ylabo0717/knowledge-web:dev
  caddy:
    image: caddy:2.1@${digest('c')}
`;

describe('配布物の compose.yaml', () => {
  it('knowledge のイメージを、出す版とダイジェストに固定する。ほかのイメージは変えない', () => {
    expect(pinImages(compose, '1.2.0', metadata)).toBe(`services:
  migrate:
    image: ghcr.io/ylabo0717/knowledge-api:1.2.0@${digest('a')}
  api:
    image: ghcr.io/ylabo0717/knowledge-api:1.2.0@${digest('a')}
  web:
    image: ghcr.io/ylabo0717/knowledge-web:1.2.0@${digest('b')}
  caddy:
    image: caddy:2.1@${digest('c')}
`);
  });

  it.each(['sha256:abc', digest('x'), `${digest('a')}\n  image: other`])(
    '不正なダイジェスト %s では配布物を作らない',
    (invalid) => {
      const broken = { ...metadata, api: { 'containerimage.digest': invalid } };
      expect(() => pinImages(compose, '1.2.0', broken)).toThrow('knowledge-api');
    },
  );

  it('作っていないイメージがあれば、配布物を作らない', () => {
    const extra = `${compose}  new:\n    image: ghcr.io/ylabo0717/knowledge-new:dev\n`;
    expect(() => pinImages(extra, '1.2.0', metadata)).toThrow('knowledge-new');
  });
});

it('配布物に入らないファイルへのリンクは、同じ版の GitHub のページに向ける', () => {
  expect(linkToRepository('[手引き](../CONTRIBUTING.md)と[監視](./monitoring/)', '1.2.0')).toBe(
    '[手引き](https://github.com/ylabo0717/knowledge/blob/v1.2.0/CONTRIBUTING.md)と[監視](./monitoring/)',
  );
});
