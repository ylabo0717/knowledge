import { ACTIVITY } from './attention';
import { renameHere } from './pending-move';
import { newUsageId, sendUsage, type UsageEvent } from './usage-recorder';
import {
  AWAY_MS,
  isLogin,
  replacesHeld,
  type VisitSource,
  visitOnLoad,
  withoutMailMark,
} from './visit';
import { WITHOUT_LOGIN } from './without-login';

type Visit = Extract<UsageEvent, { kind: 'visit' }>;

/** ログインの画面をはさんでページを読み込み直しても、はじめのきっかけで送れるように、まだ送れていない visit をタブに残す鍵 */
const HELD_KEY = 'knowledge:visit';
/** 送れなかったあと、次に送ってみるまでの間隔 */
const RETRY_MS = 60_000;

/** まだ送れていない visit。ログインの前か、通信に失敗したもの。triedAt は最後に送ってみた時刻で、一度も送っていなければ null */
let held: { visit: Visit; triedAt: number | null } | null = null;
/** このタブで最後に操作した時刻 */
let activeAt = 0;

/** ブラウザーの設定で保存を禁じていると、読むだけで例外になる。そのときはページの中だけで覚える */
function stored<T>(use: () => T): T | null {
  try {
    return use();
  } catch {
    return null;
  }
}

/**
 * 送ってみてから長くたったか。応答が届かなかっただけで記録済みかもしれず、送り直すだけだと、いま開いたことが残らない。
 * ページを読み込み直しても分かるよう、送ってみた時刻は visit と一緒にタブに残す
 */
const isStale = (triedAt: number | null) => triedAt !== null && Date.now() - triedAt > AWAY_MS;

/** 先に残したものがあれば、はじめのきっかけを残す（isStale と replacesHeld のときを除く） */
function hold(visit: Visit, triedAt: number | null = null): void {
  if (
    held === null ||
    isStale(held.triedAt) ||
    replacesHeld(held.visit.from, visit.from, new URL(window.location.href))
  ) {
    held = { visit, triedAt };
  }
  stored(() => sessionStorage.setItem(HELD_KEY, JSON.stringify(held)));
}

const visitFrom = (from: VisitSource): Visit => ({ id: newUsageId(), kind: 'visit', from });

/** ログインしていなくても開ける画面では、まだだれか分からないので送らない */
const canSend = () => !WITHOUT_LOGIN.includes(window.location.pathname);

function sendHeld(now: number): void {
  if (held === null || !canSend()) return;
  const { visit } = held;
  held = null;
  stored(() => sessionStorage.removeItem(HELD_KEY));
  // 同じ ID で送り直すので、応答だけが届かなかったときも 1 件のまま
  sendUsage(visit, () => hold(visit, now));
}

function loaded(): void {
  const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  held = JSON.parse(stored(() => sessionStorage.getItem(HELD_KEY)) ?? 'null');
  const from = visitOnLoad({
    url: new URL(window.location.href),
    referrer: document.referrer,
    type: navigation?.type ?? 'navigate',
  });
  if (from !== null) hold(visitFrom(from));
  activeAt = Date.now();
  sendHeld(activeAt);
}

/** このタブを使った。通信が戻ったときと、ログインしていなくても開ける画面から移ったときに、残っているものもここで送る */
function active(): void {
  const now = Date.now();
  if (now - activeAt > AWAY_MS) hold(visitFrom('direct'));
  activeAt = now;
  if (held?.triedAt == null || now - held.triedAt >= RETRY_MS) sendHeld(now);
}

function visibilityChanged(): void {
  if (document.visibilityState === 'visible') active();
}

/** ログインの画面を離れる。SSO のサイトから戻ったときに、ほかのサイトのリンクで来たと取り違えないよう、先に残しておく */
function leaving(): void {
  if (isLogin(window.location.pathname)) hold(visitFrom('direct'));
}

/**
 * メールの印は、URL を写してほかの人に渡したときにもメールから来たと数えないよう外す。Next.js が URL の変化を受け取れるのは
 * 最初の画面を組み終えたあとなので、少し待ってから外す
 */
function unmark(): void {
  const path = withoutMailMark(new URL(window.location.href));
  if (path !== null) renameHere(path);
}

/** このサービスを開いたことを記録し続ける。返す関数を呼ぶとやめる */
export function recordVisits(): () => void {
  const options = { capture: true, passive: true };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const start = () => {
    loaded();
    timer = setTimeout(unmark);
    document.addEventListener('visibilitychange', visibilityChanged);
    window.addEventListener('pagehide', leaving);
    for (const type of ACTIVITY) document.addEventListener(type, active, options);
  };
  // ブラウザーが先読みして描いただけの画面は、開いたことにならない。見せたときに数える
  if ((document as { prerendering?: boolean }).prerendering) {
    document.addEventListener('prerenderingchange', start, { once: true });
  } else {
    start();
  }
  return () => {
    clearTimeout(timer);
    document.removeEventListener('prerenderingchange', start);
    document.removeEventListener('visibilitychange', visibilityChanged);
    window.removeEventListener('pagehide', leaving);
    for (const type of ACTIVITY) document.removeEventListener(type, active, options);
  };
}
