// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { prepareRichPaste, toRichText } from './rich-paste';

afterEach(() => vi.unstubAllGlobals());

it('手が空いて変換を読み込むまでは文字のまま、読み込んだあとは Markdown にする。何度呼んでも読むのは 1 回だけ', async () => {
  const waiting: (() => unknown)[] = [];
  vi.stubGlobal('requestIdleCallback', (load: () => unknown) => waiting.push(load));
  prepareRichPaste();
  prepareRichPaste();
  expect(waiting).toHaveLength(1);
  expect(toRichText('<h2>題</h2>', '題')).toBeNull();
  await waiting[0]?.();
  expect(toRichText('<h2>題</h2>', '題')).toEqual({
    markdown: '## 題',
    inline: false,
    endsInMath: false,
  });
});
