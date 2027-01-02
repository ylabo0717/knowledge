// サイトの画面と連携プログラムの間の中継。頼んだ相手を確かめるだけで、原稿は通らない（連携プログラムが knowledge から直に受け取る）
import { askHost } from './host.js';
import { patternOf, siteOf } from './sender.js';
import { PROTOCOL } from './shared.mjs';

/** 利用者が許したサイトにだけ content.js を入れる。許しが変わるたびに、いまの許しから作り直す */
async function place() {
  const { origins: matches = [] } = await chrome.permissions.getAll();
  await chrome.scripting.unregisterContentScripts();
  if (matches.length === 0) return;
  await chrome.scripting.registerContentScripts([
    { id: 'page', matches, js: ['content.js'], runAt: 'document_start' },
  ]);
  // 許す前から開いていたページと、登録し直す間に開いたページにも入れる（書きかけの編集画面を読み込み直させない）。
  // 読み込みの終わらないページがあっても、ほかのページを待たせない
  for (const { id: tabId } of await chrome.tabs.query({ url: matches })) {
    chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] }).catch(() => {});
  }
}
// 入れたことと許したことの知らせは続けて届く。同時に作り直すと、同じ名前の登録が重なって失敗する
let placing = Promise.resolve();
const placeAgain = () => {
  placing = placing.then(place, place);
};
chrome.runtime.onInstalled.addListener(placeAgain);
chrome.permissions.onAdded.addListener(placeAgain);
chrome.permissions.onRemoved.addListener(placeAgain);

/** 動いているレビューを切る口。つないでいる間は service worker が止まらないので、ここに持っていてよい */
const running = new Map();

async function answer(ask, sender) {
  const origin = siteOf(sender, chrome.runtime.id);
  // 使うのをやめたあとでも、動いているものは止められるようにする。止められるのは、そのサイトが頼んだものだけ
  const review = `${origin} ${ask.reviewId}`;
  if (origin !== null && ask.type === 'stop') {
    running.get(review)?.abort();
    return { ok: true };
  }
  // 許しをやめたあとも、開いたままのページには content.js が残っている
  const permitted =
    origin !== null && (await chrome.permissions.contains({ origins: [patternOf(origin)] }));
  if (!permitted) return { ok: false, trouble: 'origin_refused' };
  if (ask.type === 'hello') return { ok: true, protocol: PROTOCOL };
  const stopper = new AbortController();
  if (ask.type === 'review') running.set(review, stopper);
  const given = await askHost(origin, ask, stopper.signal);
  running.delete(review);
  if (ask.type !== 'agents' || !given.ok) return given;
  const { preferred = null } = await chrome.storage.local.get('preferred');
  return { ...given, preferred };
}
chrome.runtime.onMessage.addListener((ask, sender, reply) => {
  answer(ask, sender).then(reply);
  // あとから答える
  return true;
});
