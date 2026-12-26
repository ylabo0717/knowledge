// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import { DraftPreview } from './draft-preview';

const getDraft = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (original) => ({
  ...(await original<typeof import('../../../lib/api')>()),
  browserApi: { notes: { getDraft }, preview: async () => ({ html: '' }) },
}));

it('読み込みに失敗しても開き直せば最新のタイトルと空の本文を確認できる', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  getDraft
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValue({ title: '新しいタイトル', markdown: '' });
  try {
    await act(async () =>
      root.render(
        <WithMessages>
          <DraftPreview id="n" pageTitle="公開中のタイトル" />
        </WithMessages>,
      ),
    );
    const details = container.querySelector('details');
    if (!details) throw new Error('下書きの欄がない');
    const toggle = () =>
      act(async () => {
        details.open = !details.open;
        details.dispatchEvent(new Event('toggle'));
      });
    await toggle();
    expect(container.textContent).toContain('下書きを読み込めませんでした');
    await toggle();
    expect(container.textContent).not.toContain('下書きを読み込めませんでした');
    await toggle();
    expect(container.textContent).toContain('新しいタイトル');
    expect(container.textContent).toContain('本文はまだありません');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
