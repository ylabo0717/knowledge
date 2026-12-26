// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ScrollArea } from './scroll-area';

let root: Root;
/** 枠の大きさが変わったことにする（jsdom は大きさを測らない） */
let resized: () => void;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function show(direction: 'ltr' | 'rtl' = 'ltr') {
  act(() =>
    root.render(
      <ScrollArea label="月ごとの推移">
        <p>中身</p>
      </ScrollArea>,
    ),
  );
  const area = document.querySelector('p')?.parentElement;
  if (!area) throw new Error('枠がない');
  area.style.direction = direction;
  return {
    area,
    measure(size: { scrollWidth: number; clientWidth: number; scrollLeft: number }) {
      for (const [name, value] of Object.entries(size)) {
        Object.defineProperty(area, name, { value, configurable: true });
      }
      act(() => resized());
    },
    scrollTo(scrollLeft: number) {
      Object.defineProperty(area, 'scrollLeft', { value: scrollLeft, configurable: true });
      act(() => {
        area.dispatchEvent(new Event('scroll'));
      });
    },
  };
}

it('中身が収まらない間だけ、名前のある領域として Tab で止まる', () => {
  const { area, measure } = show();
  measure({ scrollWidth: 300, clientWidth: 300, scrollLeft: 0 });
  expect([area.tabIndex, area.getAttribute('role')]).toEqual([-1, null]);

  measure({ scrollWidth: 500, clientWidth: 300, scrollLeft: 0 });
  expect([area.tabIndex, area.getAttribute('role'), area.getAttribute('aria-label')]).toEqual([
    0,
    'region',
    '月ごとの推移',
  ]);
});

it('送るにつれて、続きのある側が変わる', () => {
  const { area, measure, scrollTo } = show();
  measure({ scrollWidth: 500, clientWidth: 300, scrollLeft: 0 });
  expect(area.dataset.overflow).toBe('end');
  scrollTo(100);
  expect(area.dataset.overflow).toBe('start end');
  scrollTo(200);
  expect(area.dataset.overflow).toBe('start');
});

it('右端から始める枠では、開いたときに左に続きがある', () => {
  const { area, measure, scrollTo } = show('rtl');
  measure({ scrollWidth: 500, clientWidth: 300, scrollLeft: 0 });
  expect(area.dataset.overflow).toBe('start');
  scrollTo(-200);
  expect(area.dataset.overflow).toBe('end');
});
