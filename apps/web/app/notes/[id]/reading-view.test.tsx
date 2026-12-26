// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import { ReadingSettingsButton, ReadingView } from './reading-view';

it('下書きの下で公開中の本文を読んでいるとき、文字を大きくしても同じ段落が残る', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const scroll = vi.fn();
  vi.stubGlobal('scrollBy', scroll);
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  try {
    await act(async () =>
      root.render(
        <WithMessages>
          <ReadingView initial="">
            <ReadingSettingsButton />
            <div className="note-body">
              <p>下書き</p>
            </div>
            <div className="note-body" data-heading-links>
              <p>公開した段落</p>
            </div>
          </ReadingView>
        </WithMessages>,
      ),
    );
    const paragraph = document.querySelector('[data-heading-links] p');
    if (!paragraph) throw new Error('本文がない');
    paragraph.getBoundingClientRect = () =>
      new DOMRect(0, paragraph.closest('[data-reading-size="xlarge"]') ? 50 : 0, 400, 1000);
    const press = async (text: string) =>
      act(async () => {
        const button = [...document.querySelectorAll<HTMLElement>('button,label')].find(
          (b) => b.textContent === text,
        );
        if (!button) throw new Error(text);
        button.click();
      });
    await press('表示を調整');
    await press('特大');
    expect(scroll).toHaveBeenCalledWith(0, 50);
  } finally {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  }
});
