// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

it('別のタブのログインを合図に原稿を隠し、本人を確認するまで戻さない', async () => {
  const messages = new EventTarget();
  const postMessage = vi.fn();
  vi.stubGlobal(
    'BroadcastChannel',
    class {
      addEventListener = messages.addEventListener.bind(messages);
      postMessage = postMessage;
    },
  );
  const {
    beginSignInCheck,
    hiddenDraftReason,
    tellSignedIn,
    whenSignedInElsewhere,
    writerSignedIn,
  } = await import('./signed-in');
  tellSignedIn('a');
  expect(postMessage.mock.calls).toEqual([[null]]);
  const pending = beginSignInCheck();
  const refresh = vi.fn(() => hiddenDraftReason('a'));
  whenSignedInElsewhere(refresh);
  messages.dispatchEvent(new MessageEvent('message', { data: 'a' }));
  expect(refresh).toHaveReturnedWith('checkingWriter');
  writerSignedIn('a', true, pending);
  expect(hiddenDraftReason('a')).toBe('checkingWriter');
  writerSignedIn('b', true);
  expect(hiddenDraftReason('a')).toBe('writerChanged');
  writerSignedIn('a', true);
  expect(hiddenDraftReason('a')).toBeNull();
  expect(postMessage).toHaveBeenCalledTimes(1);
});
