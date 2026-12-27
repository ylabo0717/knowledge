import { expect, it } from 'vitest';
import type { MarkdownRenderer } from '../ports/index.js';
import { siteGuideReader } from './site-guide.js';

/** 本文をそのまま HTML にする偽物。results の先頭から使い、null なら変換できなかったことにする */
function setup(results: (null | undefined)[] = []) {
  const rendered: string[] = [];
  const markdown: MarkdownRenderer = {
    render: async (body) => {
      rendered.push(body);
      if (results.shift() === null) return null;
      return {
        html: body,
        links: [],
        headings: [],
        excerpt: '',
        linkContexts: new Map(),
        mentions: [],
      };
    },
  };
  return { read: siteGuideReader(markdown), rendered };
}

it('選んだ言語のひな形を返し、同時に読まれても、変換は言語ごとに 1 回だけにする', async () => {
  const { read, rendered } = setup();
  const [ja, again, en] = await Promise.all([read('ja'), read('ja'), read('en')]);
  expect(ja).toContain('## 書かないこと');
  expect(again).toBe(ja);
  expect(en).toContain('## What not to write');
  await read('ja');
  expect(rendered).toHaveLength(2);
});

it('変換できなければ投げ、次に読むときに変換し直す', async () => {
  const { read } = setup([null]);
  await expect(read('ja')).rejects.toThrow('ひな形を変換できない');
  expect(await read('ja')).toContain('## 目的');
});
