// @vitest-environment jsdom

import { act, type ReactElement, type ReactNode } from 'react';
import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const router = vi.hoisted(() => ({ bfcacheId: 'first' }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
/** いまのページに来た操作 */
const arrived = vi.hoisted(() => ({ by: 'push' as string | null }));
vi.mock('./new-note-link', () => ({ arrival: { current: () => arrived.by } }));

import { SteadyBoundary } from './steady-boundary';

let root: Root;
let container: HTMLElement;
/** 移った先の要素の id */
let landed: string[];

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  router.bfcacheId = 'first';
  arrived.by = 'push';
  landed = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    landed.push(this.id);
  };
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  window.history.replaceState(null, '', '/');
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  vi.unstubAllGlobals();
});

const page = (content: ReactElement | Promise<ReactElement>, ready = true) => (
  <SteadyBoundary ready={ready} fallback="読み込み中" keepsInput>
    {content}
  </SteadyBoundary>
);
const heading = <h2 id="note:comments">コメント</h2>;
const comments = '/notes/n-1#note:comments';
const show = (element: ReactNode) => act(async () => root.render(element));

describe('URL の節への着地', () => {
  it('リンクで移り、読み込み中の形のあとに中身が出たら、前の画面を送った位置が残っていても URL の節へ移る', async () => {
    vi.stubGlobal('scrollY', 300);
    window.history.pushState(null, '', comments);
    let arrive = (_: ReactElement) => {};
    const content = new Promise<ReactElement>((resolve) => {
      arrive = resolve;
    });
    await show(page(content, false));
    expect(container.textContent).toBe('読み込み中');
    expect(landed).toEqual([]);
    await act(async () => arrive(heading));
    expect(landed).toEqual(['note:comments']);
  });

  it('URL に節がないか、指す要素がなければ移らない', async () => {
    window.history.pushState(null, '', '/notes/n-1');
    await show(page(heading));
    router.bfcacheId = 'second';
    window.history.pushState(null, '', '/notes/n-1#none');
    await show(page(heading));
    expect(landed).toEqual([]);
  });

  it('画面を読み直しても、もう一度は移らない。同じ画面をリンクで開き直したら移る', async () => {
    window.history.pushState(null, '', comments);
    await show(page(heading));
    await show(page(heading));
    expect(landed).toHaveLength(1);

    router.bfcacheId = 'second';
    window.history.pushState(null, '', comments);
    await show(page(heading));
    expect(landed).toHaveLength(2);
  });

  it('戻る・進むで中身が作り直されたら、戻した位置のままにして移らない', async () => {
    window.history.pushState(null, '', comments);
    await show(page(heading));
    // 前の画面を残す数を超えて離れると、戻ったときに部品は作り直される
    await show(null);
    arrived.by = 'traverse';
    await show(page(heading));
    expect(landed).toHaveLength(1);
  });

  it('来た操作が分からないブラウザーでも、リンクで来たら移る。作り直した画面に戻ったときも移る', async () => {
    arrived.by = null;
    window.history.pushState(null, '', comments);
    await show(page(heading));
    expect(landed).toHaveLength(1);
    await show(null);
    await show(page(heading));
    expect(landed).toHaveLength(2);
  });

  describe('ページを新しく読み込んだとき', () => {
    const load = async (readyState: DocumentReadyState) => {
      vi.spyOn(document, 'readyState', 'get').mockReturnValue(readyState);
      window.history.pushState(null, '', comments);
      await act(async () => root.unmount());
      container.innerHTML = renderToString(page(heading));
      await act(async () => {
        root = hydrateRoot(container, page(heading));
      });
    };
    afterEach(() => vi.restoreAllMocks());

    it('読み込みの途中に中身が出たら移る', async () => {
      await load('loading');
      expect(landed).toEqual(['note:comments']);
    });

    it('読み込みの途中でも、読む人がもう送っていれば移らない', async () => {
      vi.stubGlobal('scrollY', 300);
      await load('loading');
      expect(landed).toEqual([]);
    });

    it('読み終えていれば、ブラウザーが移したあとなので移らない', async () => {
      await load('complete');
      expect(landed).toEqual([]);
    });
  });
});
