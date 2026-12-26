// @vitest-environment jsdom

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { Button } from './button';
import { Toggle } from './toggle';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
const show = (children: ReactNode) =>
  act(async () => root.render(<WithMessages>{children}</WithMessages>));

// disabled 属性で止めると、押したボタンのフォーカスが body に落ちる（jsdom では落ちないので、属性で確かめる）
it.each([
  ['Button', (onPress: () => void) => <Button disabled onClick={onPress} />],
  ['Toggle', (onPress: () => void) => <Toggle disabled pressed onPressedChange={onPress} />],
])('%s は、押せない間もフォーカスを受け、押しても何もしない', async (_, element) => {
  const press = vi.fn();
  await show(element(press));
  const button = document.querySelector('button');
  expect(button?.disabled).toBe(false);
  expect(button?.getAttribute('aria-disabled')).toBe('true');
  button?.focus();
  expect(document.activeElement).toBe(button);
  await act(async () => button?.click());
  expect(press).not.toHaveBeenCalled();
});

it('押せない送信のボタンからは、フォームを送らない', async () => {
  const submit = vi.fn((event: { preventDefault(): void }) => event.preventDefault());
  await show(
    <form onSubmit={submit}>
      <Button type="submit" disabled />
    </form>,
  );
  await act(async () => document.querySelector('button')?.click());
  expect(submit).not.toHaveBeenCalled();
});
