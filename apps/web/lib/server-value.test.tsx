// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const router = vi.hoisted(() => ({ bfcacheId: 'first' }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

import { useReopened, useServerValue } from './server-value';

type Likes = { count: number; liked: boolean };

let root: Root;
let change: (likes: Likes) => void;
const reopened = vi.fn();
function Count({ server }: { server: Likes }) {
  const [likes, setLikes] = useServerValue(server);
  useReopened(reopened);
  change = setLikes;
  return <p>{likes.count}</p>;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  router.bfcacheId = 'first';
  reopened.mockReset();
  root = createRoot(document.body);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
const arrive = (count: number) =>
  act(async () => root.render(<Count server={{ count, liked: false }} />));
const shown = () => document.body.textContent;

describe('サーバーから届いた値で始め、画面の操作で変える値', () => {
  it('読み直して違う値が届いたら、その値にする', async () => {
    await arrive(1);
    await arrive(3);
    expect(shown()).toBe('3');
  });

  it('この画面で変える前に読んだ値が後から届いても、変えた値を戻さない', async () => {
    await arrive(1);
    await act(async () => change({ count: 2, liked: true }));
    await arrive(1);
    expect(shown()).toBe('2');
  });

  it('開き直したら、前と同じ値が届いても、届いた値にする（この画面で変えたあとに、ほかの画面で戻している）', async () => {
    await arrive(1);
    await act(async () => change({ count: 2, liked: true }));
    router.bfcacheId = 'second';
    await arrive(1);
    expect(shown()).toBe('1');
  });

  it('開き直したことは、開き直すたびに 1 回だけ伝える', async () => {
    await arrive(1);
    await arrive(2);
    expect(reopened).not.toHaveBeenCalled();
    router.bfcacheId = 'second';
    await arrive(2);
    await arrive(2);
    expect(reopened).toHaveBeenCalledTimes(1);
  });
});
