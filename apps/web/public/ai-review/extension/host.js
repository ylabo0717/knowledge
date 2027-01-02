// 連携プログラム（host.mjs）との 1 往復。サイトからの頼みを運ぶ background.js と、拡張の画面 popup.js が使う
import { HOST_NAME, PROTOCOL } from './shared.mjs';

/** 連携プログラムが答えずに切れたわけ。ブラウザーは、英語の文でだけ伝える */
function troubleOf(message = '') {
  return /not found|forbidden/i.test(message) ? 'host_missing' : 'host_failed';
}

/** 連携プログラムを起動して 1 件頼む。つないでいる間は、ブラウザーが拡張の service worker を止めないので、レビューの間もつないだまま待つ。signal で切ると、連携プログラムが CLI を止める */
export function askHost(origin, ask, signal) {
  return new Promise((resolve) => {
    const port = chrome.runtime.connectNative(HOST_NAME);
    port.onMessage.addListener((answer) => {
      resolve(answer);
      port.disconnect();
    });
    port.onDisconnect.addListener(() =>
      resolve({ ok: false, trouble: troubleOf(chrome.runtime.lastError?.message) }),
    );
    // こちらから切っても onDisconnect は届かない
    signal?.addEventListener('abort', () => {
      port.disconnect();
      resolve({ ok: true });
    });
    port.postMessage({ protocol: PROTOCOL, origin, ask });
  });
}
