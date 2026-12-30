// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const changeStatus = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', () => ({ browserApi: { notes: { changeStatus } } }));

import { OutdatedButton } from './outdated-button';

let root: Root;
const button = () => document.querySelector('button');
const description = () =>
  document.getElementById(button()?.getAttribute('aria-describedby') ?? '')?.textContent;
const pressed = () => button()?.getAttribute('aria-pressed');
const press = () => act(async () => button()?.click());

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  changeStatus.mockReset();
  refresh.mockReset();
  root = createRoot(document.body);
  await act(async () =>
    root.render(
      <WithMessages>
        <OutdatedButton id="n-1" initial={false} />
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('押すと「古い」の印を付け、もう一度押すと外す。どちらも、画面の知らせを合わせるために読み直す', async () => {
  changeStatus.mockImplementation(async ({ status }: { status: string }) => ({ status }));
  await press();
  expect(pressed()).toBe('true');
  expect(refresh).toHaveBeenCalledTimes(1);
  await press();
  expect(pressed()).toBe('false');
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(changeStatus.mock.calls).toEqual([
    [{ id: 'n-1', status: 'outdated' }],
    [{ id: 'n-1', status: 'normal' }],
  ]);
});

it('押すとだれに何が伝わるかを、ツールチップと読み上げで伝える', () => {
  expect(description()).toBe('読む人に、このノートの情報は古いと知らせます');
});

it('送れなければ、押す前のままで、できなかったことを知らせる', async () => {
  changeStatus.mockRejectedValue(new TypeError('Failed to fetch'));
  await press();
  expect(pressed()).toBe('false');
  expect(refresh).not.toHaveBeenCalled();
  expect(document.querySelector('[role=alert]')?.textContent).toContain('変更できませんでした');
});
