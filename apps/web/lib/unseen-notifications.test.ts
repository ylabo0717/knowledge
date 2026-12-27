import { describe, expect, it } from 'vitest';
import type { UnseenNotifications } from './api';
import { createUnseenCount } from './unseen-notifications';

const unseen = (n: number, followed = false): UnseenNotifications => ({
  unseen: n,
  unread: n,
  followed,
});

/** 返すのをテストが決める要求 */
function request() {
  let resolve = (_: UnseenNotifications) => {};
  let reject = (_: Error) => {};
  const response = new Promise<UnseenNotifications>((ok, ng) => {
    resolve = ok;
    reject = ng;
  });
  return { response, resolve, reject };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('ベルの数（createUnseenCount）', () => {
  it('はじめは決まっておらず、応答が返ると数になり、変わったことを知らせる', async () => {
    const count = createUnseenCount();
    const seen: unknown[] = [];
    const stop = count.subscribe(() => seen.push(count.get()));
    expect(count.get()).toBe('loading');
    await count.track(Promise.resolve(unseen(3)));
    await count.track(Promise.resolve(unseen(0)));
    expect(seen).toEqual([unseen(3), unseen(0)]);
    stop();
    await count.track(Promise.resolve(unseen(1)));
    expect(seen).toEqual([unseen(3), unseen(0)]);
  });

  it('数が同じでも、フォロー中の新着の有無が変われば知らせる。どちらも同じなら知らせない', async () => {
    const count = createUnseenCount();
    const told: unknown[] = [];
    count.subscribe(() => told.push(count.get()));
    await count.track(Promise.resolve(unseen(0)));
    await count.track(Promise.resolve(unseen(0)));
    await count.track(Promise.resolve(unseen(0, true)));
    expect(told).toEqual([unseen(0), unseen(0, true)]);
  });

  it('先に送った要求の応答があとから返っても、あとに送った要求の数を書き換えない', async () => {
    const count = createUnseenCount();
    const [poll, seen] = [request(), request()];
    count.track(poll.response);
    count.track(seen.response);
    seen.resolve(unseen(0));
    await settle();
    poll.resolve(unseen(3));
    await settle();
    expect(count.get()).toEqual(unseen(0));
  });

  it('一度も数えられなければ unavailable（ログインしていない）。数えたあとの失敗では、前の数を残す', async () => {
    const count = createUnseenCount();
    await count.track(Promise.reject(new Error('401')));
    expect(count.get()).toBe('unavailable');
    await count.track(Promise.resolve(unseen(2)));
    await count.track(Promise.reject(new Error('届かない')));
    expect(count.get()).toEqual(unseen(2));
  });
});

it('新着がなくても、未読の数が変われば知らせる', async () => {
  const count = createUnseenCount();
  await count.track(Promise.resolve({ ...unseen(0), unread: 23 }));
  await count.track(Promise.resolve({ ...unseen(0), unread: 22 }));
  expect(count.get()).toEqual({ ...unseen(0), unread: 22 });
});
