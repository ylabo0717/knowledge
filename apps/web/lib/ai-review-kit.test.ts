import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { aiReviewKit } from './ai-review-kit';
import { unzip } from './testing/unzip';

const folder = `${import.meta.dirname}/../public/ai-review`;
/** 画面が配る所の代わり */
beforeEach(() => {
  vi.stubGlobal('fetch', async (path: string) => {
    return new Response(readFileSync(`${import.meta.dirname}/../public${path}`, 'utf8'));
  });
});

/** 配った版ごとの中身。利用者は、入れてある拡張が古いことを版でしか見分けられない */
const RELEASED: Record<string, string> = {
  '1.0.0': '8368dd0807f04429',
  '1.0.1': '6c0b9effb2b1acac',
};

it('連携プログラムか拡張を変えたら、版も上げている', async () => {
  const files = await unzip(await aiReviewKit('https://knowledge.example.com', 'ja'));
  const { version, ...manifest } = JSON.parse(files.get('extension/manifest.json') ?? '');
  files.set('extension/manifest.json', JSON.stringify(manifest));
  const content = createHash('sha256')
    .update(JSON.stringify([...files]))
    .digest('hex')
    .slice(0, 16);
  expect(
    RELEASED[version],
    `extension/manifest.json の version を上げ、RELEASED に '${content}' の行を足す（配ったあとの行は書き換えない）`,
  ).toBe(content);
});

it('ZIP には、フォルダーにあるファイルのすべてと、開いている knowledge と言語が入る', async () => {
  const files = await unzip(await aiReviewKit('https://knowledge.example.com', 'en'));
  const placed = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map(({ parentPath, name }) => relative(folder, join(parentPath, name)));
  expect([...files.keys()].sort()).toEqual([...placed, 'config.json'].sort());
  expect(JSON.parse(files.get('config.json') ?? '')).toEqual({
    origins: ['https://knowledge.example.com'],
    locale: 'en',
  });
});

it('1 つでも読めなければ、欠けた ZIP を作らない', async () => {
  vi.stubGlobal('fetch', async (path: string) =>
    path.endsWith('cli.mjs') ? new Response('', { status: 404 }) : new Response('中身'),
  );
  await expect(aiReviewKit('https://knowledge.example.com', 'ja')).rejects.toThrow('HTTP 404');
});
