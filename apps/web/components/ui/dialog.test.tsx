// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { AlertDialog, AlertDialogTrigger } from './alert-dialog';
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from './dialog';
import { Popover, PopoverTrigger } from './popover';

let root: Root;
const changes = vi.fn();
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  changes.mockReset();
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <WithMessages>
        <Dialog onOpenChange={(open) => changes(open)}>
          <DialogTrigger>開く</DialogTrigger>
          <DialogContent>
            <DialogTitle>題</DialogTitle>
            <DialogClose>閉じる</DialogClose>
          </DialogContent>
        </Dialog>
      </WithMessages>,
    ),
  );
  await press(button('開く'));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const button = (name: string) =>
  [...document.querySelectorAll('button')].find((el) => el.textContent === name);
/** 指やマウスで押したときと同じ順に、イベントを起こす */
const press = (element: Element | null | undefined) =>
  act(async () => {
    const init = { bubbles: true, cancelable: true, composed: true };
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'])
      element?.dispatchEvent(new MouseEvent(type, init));
  });
const isOpen = () => document.querySelector('[role=dialog]') !== null;
const wait = (ms: number) => act(async () => vi.advanceTimersByTime(ms));

it('外を押すと閉じる', async () => {
  await wait(500);
  await press(document.body);
  expect(isOpen()).toBe(false);
  expect(changes.mock.calls).toEqual([[true], [false]]);
});

it('開くボタンを続けて押しても閉じないよう、開いた直後に外を押しても閉じない', async () => {
  await wait(200);
  await press(document.body);
  expect(isOpen()).toBe(true);
  expect(changes.mock.calls).toEqual([[true]]);
});

it('開いた直後は、同じ位置に出た中のボタンに 2 回目が当たらないよう、少しの間だけ覆いを重ねる', async () => {
  const covered = () =>
    document
      .querySelector('[role=dialog]')
      ?.lastElementChild?.matches('[data-slot=second-press-guard]');
  expect(covered()).toBe(true);
  await wait(500);
  expect(covered()).toBe(false);
  await press(button('閉じる'));
  expect(isOpen()).toBe(false);
});

it.each([
  ['ダイアログ', Dialog, DialogTrigger],
  ['確かめるダイアログ', AlertDialog, AlertDialogTrigger],
  ['小さな面', Popover, PopoverTrigger],
] as const)('%sを開くボタンは、押せなくなってもフォーカスを失わない', async (_, Root, Trigger) => {
  const show = (disabled: boolean) =>
    act(async () =>
      root.render(
        <WithMessages>
          <Root key="b">
            <Trigger disabled={disabled}>公開設定へ</Trigger>
          </Root>
        </WithMessages>,
      ),
    );
  await show(false);
  await act(async () => button('公開設定へ')?.focus());
  await show(true);
  expect(document.activeElement).toBe(button('公開設定へ'));
  await press(button('公開設定へ'));
  expect(document.querySelector('[role=dialog], [role=alertdialog]')).toBeNull();
});
