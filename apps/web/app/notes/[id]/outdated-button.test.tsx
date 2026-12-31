// @vitest-environment jsdom

import { act, type ComponentProps, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
const changeStatus = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', () => ({ browserApi: { notes: { changeStatus } } }));

import { OutdatedButton } from './outdated-button';

const settled = vi.fn();
let root: Root;
/** 確定した状態を持つ、親（PublishedActions）の代わり */
function Shown(props: Omit<ComponentProps<typeof OutdatedButton>, 'onChange'>) {
  const [now, setNow] = useState(props.outdated);
  const change = (next: boolean) => {
    settled(next);
    setNow(next);
  };
  return <OutdatedButton {...props} outdated={now} onChange={change} />;
}
const button = () => document.querySelector('button');
const description = () =>
  document.getElementById(button()?.getAttribute('aria-describedby') ?? '')?.textContent;
const pressed = () => button()?.getAttribute('aria-pressed');
const press = () => act(async () => button()?.click());

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  changeStatus.mockReset();
  settled.mockReset();
  root = createRoot(document.body);
  await act(async () =>
    root.render(
      <WithMessages>
        <Shown onConflict={vi.fn()} id="n-1" outdated={false} successorId={null} />
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('押すと「古い」の印を付け、もう一度押すと外す。どちらも、離れて出る画面の知らせを合わせるために知らせる', async () => {
  changeStatus.mockImplementation(async ({ status }: { status: string }) => ({ status }));
  await press();
  expect(pressed()).toBe('true');
  expect(settled).toHaveBeenCalledTimes(1);
  await press();
  expect(pressed()).toBe('false');
  expect(settled).toHaveBeenCalledTimes(2);
  expect(changeStatus.mock.calls).toEqual([
    [{ id: 'n-1', status: 'outdated' }],
    [{ id: 'n-1', status: 'normal', expectedSuccessorId: null }],
  ]);
});

it('押すとだれに何が伝わるかを、ツールチップと読み上げで伝える', () => {
  expect(description()).toBe('読む人に、このノートの情報は古いと知らせます');
});

it('送れなければ、押す前のままで、できなかったことを知らせる', async () => {
  changeStatus.mockRejectedValue(new TypeError('Failed to fetch'));
  await press();
  expect(pressed()).toBe('false');
  expect(settled).not.toHaveBeenCalled();
  expect(document.querySelector('[role=alert]')?.textContent).toContain('変更できませんでした');
});

it('印を消すときは、読み込んだ案内先を送る。競合しても印は残す', async () => {
  await act(async () =>
    root.render(
      <WithMessages>
        <Shown onConflict={vi.fn()} key="shown" id="n-1" outdated successorId="previous" />
      </WithMessages>,
    ),
  );
  changeStatus.mockRejectedValue(new TypeError('Failed to fetch'));
  await press();
  expect(changeStatus).toHaveBeenCalledWith({
    id: 'n-1',
    status: 'normal',
    expectedSuccessorId: 'previous',
  });
  expect(pressed()).toBe('true');
});
