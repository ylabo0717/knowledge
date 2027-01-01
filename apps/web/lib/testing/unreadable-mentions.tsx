import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';

export const person = (handle: string) => ({
  id: `u-${handle}`,
  handle,
  displayName: handle,
  disabled: false,
});
export const reader = person('reader');
/** 本文で呼んだ人。reader はいつも読める */
export const CALLED = ['kenta', 'yui'];
export const mentions = [reader, ...CALLED.map(person)];
export const label = (handle: string) => `${handle}さんを読める人に追加`;
/** 名前で探す。選択肢（radio）の名前は、囲む label の文字 */
export const named = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button, [role=radio]')].find(
    (b) =>
      (b.getAttribute('aria-label') ?? b.closest('label')?.textContent ?? b.textContent) === name,
  );
export const click = (name: string) =>
  act(async () => {
    named(name)?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
/** 読めない人として出ている人 */
export const shown = () =>
  [...(document.querySelector('[role=note]')?.querySelectorAll('li') ?? [])].map(
    (li) => li.textContent?.match(/@([a-z]+)/)?.[1],
  );
/** 読めない人の知らせに出る文のすべて */
export const notice = () => document.querySelector('[role=note]')?.textContent ?? null;
export const noticeOf = (handles: string[], how: 'ボタン' | { 案内: string }) =>
  [
    `このままでは、本文で呼んだ次の ${handles.length} 人はこのノートを読めず、呼んだことの通知も届きません。`,
    ...handles.map((handle) => `${handle} @${handle}${how === 'ボタン' ? '読める人に追加' : ''}`),
    how === 'ボタン' ? '' : how.案内,
  ].join('');
export const focused = () => {
  const element = document.activeElement;
  return element?.getAttribute('aria-label') ?? element?.textContent ?? null;
};
export const ALL_IN = '本文で呼んだ人は全員、読める人に入っています。';

export async function mounted<T>(
  node: ReactNode,
  run: (show: (next: ReactNode) => Promise<void>) => Promise<T>,
): Promise<T | string> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    const show = (next: ReactNode) =>
      act(async () => root.render(<WithMessages>{next}</WithMessages>));
    await show(node);
    return await run(show);
  } catch (error) {
    return String(error);
  } finally {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  }
}
