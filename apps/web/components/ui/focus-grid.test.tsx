// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FocusGrid, FocusGridItem } from './focus-grid';

const chosen = vi.fn();
let root: Root;
const show = (items: string[]) =>
  act(async () =>
    root.render(
      <FocusGrid>
        {items.map((item) => (
          <li key={item}>
            <FocusGridItem
              value={item}
              render={<button type="button" />}
              onClick={() => chosen(item)}
            >
              {item}
            </FocusGridItem>
          </li>
        ))}
      </FocusGrid>,
    ),
  );
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  chosen.mockReset();
  // jsdom は並べないので、1 行に 3 つずつ並んだ位置を返す
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const at = [...document.querySelectorAll('button')].indexOf(this as HTMLButtonElement);
    return new DOMRect((at % 3) * 10, Math.floor(at / 3) * 10, 10, 10);
  });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await show(['1', '2', '3', '4', '5', '6', '7', '8']);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const stops = () =>
  [...document.querySelectorAll('button')]
    .filter((el) => el.tabIndex === 0)
    .map((el) => el.textContent);
async function keys(...names: string[]) {
  let event = new KeyboardEvent('keydown');
  for (const key of names) {
    event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    await act(async () => document.activeElement?.dispatchEvent(event));
  }
  return { at: document.activeElement?.textContent, handled: event.defaultPrevented };
}
const focus = (item: string) =>
  act(async () =>
    [...document.querySelectorAll('button')].find((el) => el.textContent === item)?.focus(),
  );

it('Tab で止まるのは 1 つだけで、矢印のキーで見えている並びのとおりに移る', async () => {
  expect(stops()).toEqual(['1']);
  await focus('1');
  expect((await keys('ArrowRight')).at).toBe('2');
  expect((await keys('ArrowDown')).at).toBe('5');
  expect((await keys('ArrowLeft')).at).toBe('4');
  expect((await keys('End')).at).toBe('8');
  expect((await keys('Home')).at).toBe('1');
  expect((await keys('ArrowDown')).at).toBe('4');
  expect(stops()).toEqual(['4']);
  expect(chosen).not.toHaveBeenCalled();
});

it('端では動かず、面も送らない。ほかのキーは奪わない', async () => {
  await focus('3');
  expect(await keys('ArrowRight')).toEqual({ at: '3', handled: true });
  expect(await keys('ArrowUp')).toEqual({ at: '3', handled: true });
  expect(await keys('Enter')).toEqual({ at: '3', handled: false });
});

it('一覧を離れたあとに、止まる所にあった項目が消えても、残った項目に止まれる', async () => {
  await focus('5');
  await act(async () => (document.activeElement as HTMLElement).blur());
  expect(stops()).toEqual(['5']);
  await show(['6', '7']);
  expect(stops()).toEqual(['6']);
});
