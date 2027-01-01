// サイトの画面と連携プログラムの間の中継。頼んだ相手を確かめるだけで、原稿は通らない（連携プログラムが knowledge から直に受け取る）
import { askHost, PROTOCOL } from './host.js';
import { patternOf, siteOf } from './sender.js';

/** 利用者が許したサイトにだけ content.js を入れる。許しが変わるたびに、いまの許しから作り直す */
async function place() {
  const { origins: matches = [] } = await chrome.permissions.getAll();
  const ids = ['page'];
  const placed = await chrome.scripting.getRegisteredContentScripts({ ids });
  if (placed.length > 0) await chrome.scripting.unregisterContentScripts({ ids });
  if (matches.length > 0) {
    await chrome.scripting.registerContentScripts([
      { id: 'page', matches, js: ['content.js'], runAt: 'document_start' },
    ]);
  }
}
// 入れたことと許したことの知らせは続けて届く。同時に作り直すと、同じ名前の登録が重なって失敗する
let placing = Promise.resolve();
const placeAgain = () => {
  placing = placing.then(place, place);
};
chrome.runtime.onInstalled.addListener(placeAgain);
chrome.permissions.onRemoved.addListener(placeAgain);
chrome.permissions.onAdded.addListener(async ({ origins = [] }) => {
  placeAgain();
  // 開いているページでも、再読み込みせずに使えるようにする（書きかけの編集画面を読み込み直させない）
  for (const { id: tabId } of origins.length > 0 ? await chrome.tabs.query({ url: origins }) : []) {
    await chrome.scripting
      .executeScript({ target: { tabId }, files: ['content.js'] })
      .catch(() => {});
  }
});

async function answer(ask, sender) {
  const origin = siteOf(sender, chrome.runtime.id);
  // 許しをやめたあとも、開いたままのページには content.js が残っている
  const permitted =
    origin !== null && (await chrome.permissions.contains({ origins: [patternOf(origin)] }));
  if (!permitted) return { ok: false, trouble: 'origin_refused' };
  if (ask.type === 'hello') return { ok: true, protocol: PROTOCOL };
  const given = await askHost(origin, ask);
  if (ask.type !== 'agents' || !given.ok) return given;
  const { preferred = null } = await chrome.storage.local.get('preferred');
  return { ...given, preferred };
}
chrome.runtime.onMessage.addListener((ask, sender, reply) => {
  answer(ask, sender).then(reply);
  // あとから答える
  return true;
});
