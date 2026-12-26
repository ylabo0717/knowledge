// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { RankedTable } from './ranked-table';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom にない
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  root = createRoot(document.body);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const row = (name: string) => (
  <tr>
    <td>{name}</td>
  </tr>
);
const show = (rest: { count: number; rows: React.ReactNode } | null) =>
  act(async () =>
    root.render(
      <WithMessages>
        <RankedTable label="集計" head={null} top={row('上位')} rest={rest} />
      </WithMessages>,
    ),
  );
const shown = () =>
  [...document.querySelectorAll('tbody:not([hidden]) td')].map((cell) => cell.textContent);

it('残りは押すまで隠し、もう一度押すとまた隠す', async () => {
  await show({ count: 95, rows: row('残り') });
  const button = document.querySelector('button');
  expect(shown()).toEqual(['上位']);
  expect(button?.textContent).toBe('残りの 95 本を表示');
  await act(async () => button?.click());
  expect(shown()).toEqual(['上位', '残り']);
  expect(button?.getAttribute('aria-expanded')).toBe('true');
  await act(async () => button?.click());
  expect(shown()).toEqual(['上位']);
});

it('残りがなければ、ボタンを出さない', async () => {
  await show(null);
  expect(document.querySelector('button')).toBeNull();
});
