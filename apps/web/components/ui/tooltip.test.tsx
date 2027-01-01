// @vitest-environment jsdom
import { act } from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HelpTip } from './tooltip';

let root: Root;
let container: HTMLElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom にはないので、ないままだと部品が吹き出しを body の下へ出し、ブラウザーと違う形になる
  HTMLElement.prototype.showPopover = () => {};
  container = document.createElement('div');
  document.body.append(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  Reflect.deleteProperty(HTMLElement.prototype, 'showPopover');
  vi.unstubAllGlobals();
});

// 段落の中に置けない要素を出すと、ブラウザーは段落をそこで閉じる。サーバーの HTML と形が変わり、React がページを描き直す
it('段落の中の「?」も、サーバーの HTML のまま動き出す', async () => {
  const page = (
    <p>
      自分用のチェック
      <HelpTip label="説明">自分だけに見えます。</HelpTip>
    </p>
  );
  container.innerHTML = renderToString(page);
  const mismatched = vi.fn();
  await act(async () => {
    root = hydrateRoot(container, page, { onRecoverableError: mismatched });
  });
  expect(mismatched).not.toHaveBeenCalled();
  expect(container.querySelector('p [role="tooltip"]')?.textContent).toBe('自分だけに見えます。');
});
