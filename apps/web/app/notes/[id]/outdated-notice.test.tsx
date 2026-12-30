// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

const router = vi.hoisted(() => ({ bfcacheId: 'first', refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const api = vi.hoisted(() => ({ linkPreviews: vi.fn(), changeStatus: vi.fn(), search: vi.fn() }));
vi.mock('../../../lib/api', () => ({
  browserApi: {
    notes: { linkPreviews: api.linkPreviews, changeStatus: api.changeStatus },
    search: api.search,
  },
}));

import { OutdatedNotice } from './outdated-notice';

const newer = { id: 'n-2', title: '新しい手順', status: 'normal' } as const;
const author = { id: 'u-1', handle: 'sato', displayName: '佐藤', disabled: false };
const found = (id: string, title: string) => ({
  id,
  title,
  revision: 4,
  status: 'normal',
  emoji: null,
  author,
});

let root: Root;
const show = (props: Partial<Parameters<typeof OutdatedNotice>[0]>) =>
  act(async () =>
    root.render(
      <WithMessages>
        <OutdatedNotice id="n-1" successor={null} manages={false} {...props} />
      </WithMessages>,
    ),
  );
const link = () => document.querySelector('a');
const input = () => document.querySelector('input');
const removeButton = () => document.querySelector('button[data-agent-confirm]');
const told = () => document.querySelector('p[role=status]')?.textContent;

/** 欄に q を打ち、出た候補を返す */
const search = async (q: string) => {
  await act(async () => {
    const box = input();
    box?.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(box, q);
    box?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => vi.advanceTimersByTime(1000));
  return [...document.querySelectorAll<HTMLElement>('[role=option]')];
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  api.changeStatus.mockReset();
  api.linkPreviews.mockReset();
  api.search.mockReset();
  router.refresh.mockReset();
  root = createRoot(document.body);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('読める新しいノートがあれば、題のリンクを出す。それも古ければ「古い情報」の印を添える', async () => {
  await show({ successor: newer });
  expect(link()?.getAttribute('href')).toBe('/notes/n-2');
  expect(link()?.textContent).toBe('新しい手順');
  expect(document.body.textContent).not.toContain('古い情報');
  await show({ successor: { ...newer, title: '', status: 'outdated' } });
  expect(link()?.textContent).toBe('無題');
  expect(document.body.textContent).toContain('古い情報');
});

it('循環した案内をたどるリンクは出さず、持ち主は案内を外せる', async () => {
  await show({ manages: true, successor: { ...newer, status: 'outdated', stop: 'cycle' } });
  expect(link()?.getAttribute('href')).toBeUndefined();
  expect(document.body.textContent).toContain(
    '「新しい手順」から案内をたどると、すでに通ったノートに戻ります',
  );
  api.changeStatus.mockResolvedValue({ status: 'outdated', successor: null });
  await act(async () => (removeButton() as HTMLElement | null)?.click());
  expect(api.changeStatus).toHaveBeenCalledWith({
    id: 'n-1',
    successorId: null,
    expectedSuccessorId: 'n-2',
  });
});

it('新しいノートを選んでいないか、読めなければ、リンクも、あることも出さない。ほかの人には選ぶ欄を出さない', async () => {
  await show({});
  expect(document.body.textContent).toBe(
    '書いた人が、このノートの情報は古いとしています。新しい情報を確認してください。',
  );
  expect(input()).toBeNull();
});

it('持ち主が候補から選ぶとすぐ保存し、画面を読み直す。このノート自身と、いま選んであるノートは候補に出さない', async () => {
  api.search.mockResolvedValue({
    results: [found('n-1', 'このノート'), found('n-2', '新しい手順'), found('n-3', '別の手順')],
    nextCursor: null,
  });
  await show({ manages: true, successor: newer });
  const options = await search('手順');
  expect(options.map((option) => option.textContent)).toEqual([
    expect.stringContaining('別の手順'),
  ]);
  api.changeStatus.mockResolvedValue({
    status: 'outdated',
    successor: { ...newer, id: 'n-3', title: '別の手順', stop: 'limit' },
  });
  await act(async () => options[0]?.click());
  expect(api.changeStatus.mock.calls).toEqual([
    [{ id: 'n-1', successorId: 'n-3', successorRevision: 4 }],
  ]);
  expect(told()).toBe('「別の手順」を案内先に選びました');
  expect(router.refresh).toHaveBeenCalledTimes(1);
});

it('リンクを削除すると、フォーカスを選ぶ欄へ移す。送れなければ、できなかったことを知らせる', async () => {
  await show({ manages: true, successor: newer });
  api.changeStatus.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await act(async () => (removeButton() as HTMLElement | null)?.click());
  expect(document.querySelector('[role=alert]')?.textContent).toContain('変更できませんでした');
  // 応答だけが届かず、変わっていることがある
  expect(router.refresh).toHaveBeenCalledTimes(1);
  api.changeStatus.mockResolvedValue({ status: 'outdated', successor: null });
  await act(async () => (removeButton() as HTMLElement | null)?.click());
  expect(api.changeStatus).toHaveBeenLastCalledWith({
    id: 'n-1',
    successorId: null,
    expectedSuccessorId: 'n-2',
  });
  expect(told()).toBe('リンクを削除しました');
  expect(document.activeElement).toBe(input());
  await show({ manages: true });
  expect(removeButton()).toBeNull();
});

it('保存を待つ間に選び直すと、続けて送り、最後に選んだものの結果だけを知らせる', async () => {
  api.search.mockResolvedValue({
    results: [found('n-2', '間違えた手順'), found('n-3', '別の手順')],
    nextCursor: null,
  });
  const answers: ((saved: unknown) => void)[] = [];
  api.changeStatus.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
  await show({ manages: true });
  const [wrong] = await search('手順');
  await act(async () => wrong?.click());
  const right = (await search('別の手順')).at(-1);
  await act(async () => right?.click());
  expect(api.changeStatus.mock.calls).toEqual([
    [{ id: 'n-1', successorId: 'n-2', successorRevision: 4 }],
  ]);
  await act(async () => answers[0]?.({ status: 'outdated', successor: newer }));
  expect(told()).toBe('');
  expect(api.changeStatus).toHaveBeenLastCalledWith({
    id: 'n-1',
    successorId: 'n-3',
    successorRevision: 4,
  });
  const chosen = { ...newer, id: 'n-3', title: '別の手順' };
  await act(async () => answers[1]?.({ status: 'outdated', successor: chosen }));
  expect(told()).toBe('「別の手順」を案内先に選びました');
});

it('選び直したものだけ送れなければ、できなかったことを知らせ、先に保存されたものに画面を合わせる', async () => {
  api.search.mockResolvedValue({
    results: [found('n-2', '間違えた手順'), found('n-3', '別の手順')],
    nextCursor: null,
  });
  const answers: { resolve: (saved: unknown) => void; reject: (e: unknown) => void }[] = [];
  api.changeStatus.mockImplementation(
    () => new Promise((resolve, reject) => answers.push({ resolve, reject })),
  );
  await show({ manages: true });
  const [wrong] = await search('手順');
  await act(async () => wrong?.click());
  const right = (await search('別の手順')).at(-1);
  await act(async () => right?.click());
  await act(async () => answers[0]?.resolve({ status: 'outdated', successor: newer }));
  expect(router.refresh).not.toHaveBeenCalled();
  await act(async () => answers[1]?.reject(new TypeError('Failed to fetch')));
  expect(document.querySelector('[role=alert]')?.textContent).toContain('変更できませんでした');
  expect(router.refresh).toHaveBeenCalledTimes(1);
});

it('ほかの画面で印を外していたら、変えたとは知らせずに画面を読み直す', async () => {
  await show({ manages: true, successor: newer });
  api.changeStatus.mockResolvedValue({ status: 'normal', successor: null });
  await act(async () => (removeButton() as HTMLElement | null)?.click());
  expect(told()).toBe('');
  expect(router.refresh).toHaveBeenCalledTimes(1);
});

it('候補が変わったら最新の題と抜粋を示し、選び直すまで保存しない', async () => {
  api.search.mockResolvedValue({ results: [found('n-2', '受付')], nextCursor: null });
  api.changeStatus.mockRejectedValueOnce(
    new ORPCError('SUCCESSOR_CHANGED', { defined: true, status: 409 }),
  );
  api.linkPreviews.mockResolvedValueOnce({
    notes: [{ id: 'n-2', title: '別地域', excerpt: '対象外' }],
  });
  await show({ manages: true });
  const [option] = await search('受付');
  await act(async () => option?.click());
  const alert = document.querySelector('[role=alert]')?.textContent;
  expect(alert).toContain('別地域');
  expect(alert).toContain('対象外');
  expect(api.changeStatus).toHaveBeenCalledTimes(1);
});

it('削除前に差し替わったら再確認を求め、読み直した案内を外すときはそのIDを送る', async () => {
  await show({ manages: true, successor: newer });
  api.changeStatus.mockRejectedValueOnce(
    new ORPCError('SUCCESSOR_CHANGED', { defined: true, status: 409 }),
  );
  await act(async () => (removeButton() as HTMLElement)?.click());
  expect(document.querySelector('[role=alert]')?.textContent).toContain('確認');
  expect(router.refresh).toHaveBeenCalledTimes(1);
  await show({ manages: true, successor: { ...newer, id: 'n-3' } });
  api.changeStatus.mockResolvedValueOnce({ status: 'outdated', successor: null });
  await act(async () => (removeButton() as HTMLElement)?.click());
  expect(api.changeStatus).toHaveBeenLastCalledWith({
    id: 'n-1',
    successorId: null,
    expectedSuccessorId: 'n-3',
  });
});

it('削除の応答を待つ間にもう一度押しても、送信は1回で削除できたことを知らせる', async () => {
  let finish = () => {};
  api.changeStatus
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ status: 'outdated', successor: null });
        }),
    )
    .mockRejectedValueOnce(new ORPCError('SUCCESSOR_CHANGED', { defined: true, status: 409 }));
  await show({ manages: true, successor: newer });
  const remove = () => act(async () => (removeButton() as HTMLElement)?.click());
  await remove();
  expect(removeButton()?.getAttribute('aria-disabled')).toBe('true');
  await remove();
  await act(async () => finish());
  expect(api.changeStatus).toHaveBeenCalledTimes(1);
  expect(told()).toBe('リンクを削除しました');
  expect(document.querySelector('[role=alert]')).toBeNull();
});

it('更新された候補の抜粋を読めなくても、保存しなかったことと選び直す手順を知らせる', async () => {
  api.search.mockResolvedValue({ results: [found('n-2', '受付')], nextCursor: null });
  api.changeStatus.mockRejectedValueOnce(
    new ORPCError('SUCCESSOR_CHANGED', { defined: true, status: 409 }),
  );
  api.linkPreviews.mockRejectedValueOnce(new TypeError('通信断'));
  await show({ manages: true });
  const [option] = await search('受付');
  await act(async () => option?.click());
  const alert = document.querySelector('[role=alert]')?.textContent;
  expect(alert).toContain('更新されたため、リンクを変更しませんでした');
  expect(alert).toContain('もう一度選んでください');
  expect(api.changeStatus).toHaveBeenCalledTimes(1);
});
