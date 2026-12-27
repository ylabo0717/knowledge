import { expect, it } from 'vitest';
import type { MarkdownRenderer } from '../ports/index.js';
import { siteGuideReader } from './site-guide.js';

/** 本文をそのまま HTML にする偽物。failFirst なら、最初の 1 回は変換できなかったことにする */
function setup({ failFirst = false } = {}) {
  const rendered: string[] = [];
  const markdown: MarkdownRenderer = {
    render: async (body) => {
      rendered.push(body);
      if (failFirst && rendered.length === 1) return null;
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

it('選んだ言語のひな形を返し、2 回目からは変換し直さない', async () => {
  const { read, rendered } = setup();
  const ja = await read('ja');
  expect(ja).toContain('## 書かないこと');
  expect(await read('en')).toContain('## What not to write');
  expect(await read('ja')).toBe(ja);
  expect(rendered).toHaveLength(2);
});

it('変換できなければ投げ、次に読むときに変換し直す', async () => {
  const { read } = setup({ failFirst: true });
  await expect(read('ja')).rejects.toThrow('ひな形を変換できない');
  expect(await read('ja')).toContain('## 目的');
});
