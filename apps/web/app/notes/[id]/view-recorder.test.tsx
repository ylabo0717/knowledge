// @vitest-environment jsdom
import { Activity, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const recordView = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', () => ({ browserApi: { notes: { recordView } } }));

import { noteReads, onUnreadChanged } from '../../../lib/read-notes';
import { READ_AFTER_MS, ViewRecorder } from './view-recorder';

let root: Root;
const open = (id: string) => act(async () => root.render(<ViewRecorder id={id} />));
const wait = (ms: number) => act(async () => vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  recordView.mockReset().mockResolvedValue(undefined);
  root = createRoot(document.createElement('div'));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('5 秒見えていたら 1 回だけ送り、記録が済んだノートを既読として覚え、未読を数え直す', async () => {
  let finish = () => {};
  recordView.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
  const recount = vi.fn();
  const stop = onUnreadChanged(recount);
  await open('n-1');
  await wait(READ_AFTER_MS - 1);
  expect(recordView).not.toHaveBeenCalled();
  await wait(1);
  expect(recordView).toHaveBeenCalledExactlyOnceWith({ params: { id: 'n-1' }, body: {} });
  expect(noteReads.get('n-1')?.on).toBeUndefined();
  // 記録が済む前に数え直すと、減る前の数になる
  expect(recount).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(noteReads.get('n-1')?.on).toBe(true);
  expect(recount).toHaveBeenCalledOnce();
  stop();
});

it('開いたままなら何度も送らず、ほかのページから戻って 5 秒見えていたら、読み返しとしてもう 1 回送る', async () => {
  // 離れたページは消えずに隠れ、戻ると同じ部品がまた見える（next.config の cacheComponents）
  const show = (mode: 'visible' | 'hidden') =>
    act(async () =>
      root.render(
        <Activity mode={mode}>
          <ViewRecorder id="n-again" />
        </Activity>,
      ),
    );
  await show('visible');
  await wait(READ_AFTER_MS * 3);
  expect(recordView).toHaveBeenCalledOnce();

  await show('hidden');
  await wait(READ_AFTER_MS);
  expect(recordView).toHaveBeenCalledOnce();

  await show('visible');
  await wait(READ_AFTER_MS - 1);
  expect(recordView).toHaveBeenCalledOnce();
  await wait(1);
  expect(recordView).toHaveBeenCalledTimes(2);
});

it('5 秒たつ前に離れたら送らず、記録に失敗したら覚えない', async () => {
  await open('n-short');
  await wait(READ_AFTER_MS - 1);
  await act(async () => root.render(null));
  await wait(READ_AFTER_MS);
  expect(recordView).not.toHaveBeenCalled();

  recordView.mockRejectedValue(new TypeError('Failed to fetch'));
  await open('n-failed');
  await wait(READ_AFTER_MS);
  expect(recordView).toHaveBeenCalledOnce();
  expect(noteReads.get('n-failed')?.on).toBeUndefined();
});
