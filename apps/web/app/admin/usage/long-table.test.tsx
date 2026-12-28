// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import { LongTable } from './long-table';

it('はじめの行と残りの行の表が横にあふれても、読み上げの領域の名前が重ならない', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom は大きさを測らないので、どの枠もあふれていることにする
  vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(600);
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(300);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: () => void) {}
      observe() {
        this.callback();
      }
      disconnect() {}
    },
  );
  const container = document.createElement('div');
  const root = createRoot(container);
  act(() =>
    root.render(
      <WithMessages>
        <LongTable
          label="タグごとの数"
          head={<th>タグ</th>}
          rows={Array.from({ length: 9 }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 並びの変わらない、テストの行
            <tr key={i} />
          ))}
          cut={false}
        />
      </WithMessages>,
    ),
  );
  const names = [...container.querySelectorAll('[role=region]')].map((area) =>
    area.getAttribute('aria-label'),
  );
  act(() => root.unmount());
  expect(names).toHaveLength(2);
  expect(new Set(names).size).toBe(2);
});
