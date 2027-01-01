// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

// ZIP を作る所は lib/claude-desktop.test.ts で確かめる（jsdom の Blob は、ZIP を作る道具が読めない）
const made = vi.hoisted(() => vi.fn(async (..._: unknown[]) => new Blob()));
vi.mock('../../../lib/claude-desktop', () => ({ claudeDesktopExtension: made }));

import { until } from '../../../lib/testing/until';
import { ClaudeDesktop } from './claude-desktop';

let root: Root;
let saved: string[];
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  saved = [];
  URL.createObjectURL ??= () => '';
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:a');
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push(this.download);
  });
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <WithMessages>
        <ClaudeDesktop url="https://knowledge.example.com/mcp" />
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const press = () => act(async () => document.querySelector('button')?.click());

it('用意できなければファイルを保存せずに知らせ、もう一度押すと保存する', async () => {
  const answers = [
    () => Promise.reject(new TypeError('Failed to fetch')),
    async () => new Response('見つからない', { status: 404 }),
    async () => new Response('中継'),
  ];
  vi.stubGlobal('fetch', () => answers.shift()?.());
  for (const failure of ['届かない', 'ない']) {
    await press();
    expect(document.querySelector('[role="alert"]')?.textContent, failure).toContain(
      '用意できませんでした',
    );
    expect(saved).toEqual([]);
  }
  await press();
  await until(() => expect(saved).toEqual(['knowledge.mcpb']));
  expect(made.mock.calls).toEqual([
    [
      'https://knowledge.example.com/mcp',
      'ja',
      '中継',
      expect.objectContaining({ tokenTitle: 'トークン' }),
    ],
  ]);
  expect(document.querySelector('[role="alert"]')).toBeNull();
});
