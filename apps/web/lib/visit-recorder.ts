import { ACTIVITY } from './attention';
import { renameHere } from './pending-move';
import { newUsageId, sendUsage, type UsageEvent } from './usage-recorder';
import { type VisitSource, visitOnLoad, visitOnReturn, withoutMailMark } from './visit';
import { WITHOUT_LOGIN } from './without-login';

type Visit = Extract<UsageEvent, { kind: 'visit' }>;

/** 最後に見ていた時刻。どのタブで見ていても 1 つ */
const LAST_SEEN_KEY = 'knowledge:last-seen';
/** まだ送れていない、開いたこと。ログインしてから送る。このタブだけのもので、開いたと数えなかったなら null */
const WAITING_KEY = 'knowledge:visit';

/** ブラウザーの設定で保存を禁じていると、読むだけで例外になる。そのときは何も残っていないものとする */
function stored<T>(use: () => T): T | null {
  try {
    return use();
  } catch {
    return null;
  }
}

/** このタブで最後に見ていた時刻。端末に残せないブラウザーで、タブに戻るたびに数えないために使う */
let seenInTab: number | null = null;
/** ログアウトした。次の人を前の人の続きとみなさないよう、このページではもう何も残さない */
let forgotten = false;

function lastSeen(): number | null {
  const at = stored(() => localStorage.getItem(LAST_SEEN_KEY));
  return at === null ? seenInTab : Number(at);
}

function seenNow(): void {
  if (forgotten) return;
  seenInTab = Date.now();
  stored(() => localStorage.setItem(LAST_SEEN_KEY, String(seenInTab)));
}

/** 送れずに残っている、開いたこと。残っていなければ undefined */
function waiting(): Visit | null | undefined {
  const text = stored(() => sessionStorage.getItem(WAITING_KEY));
  return text === null ? undefined : JSON.parse(text);
}

const wait = (visit: Visit | null) =>
  stored(() => sessionStorage.setItem(WAITING_KEY, JSON.stringify(visit)));

const visitFrom = (from: VisitSource | null): Visit | null =>
  from && { id: newUsageId(), kind: 'visit', from };

/**
 * 開いたことを送る。ログインしていなくても開ける画面ではまだ送れないので、残してログインのあとに送る。
 * SSO から戻ったときに、ほかのサイトから来たと数え直さないよう、数えなかったこと（null）も残す
 */
function record(visit: Visit | null): void {
  if (WITHOUT_LOGIN.includes(window.location.pathname)) {
    wait(visit);
    return;
  }
  stored(() => sessionStorage.removeItem(WAITING_KEY));
  // ログインが切れていたら、ログインし直したあとの読み込みで送り直す。同じ ID なので、届いていても 1 件のまま
  if (visit !== null) sendUsage(visit, () => void wait(visit));
}

function loaded(): void {
  const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  const now = Date.now();
  const kept = waiting();
  const from =
    kept === null
      ? visitOnReturn(lastSeen(), now)
      : visitOnLoad({
          url: new URL(window.location.href),
          referrer: document.referrer,
          type: navigation?.type ?? 'navigate',
          lastSeen: lastSeen(),
          now,
        });
  record(kept ?? visitFrom(from));
  seenNow();
}

/** 画面の前に人がいる。しばらく離れていたなら、開いたと数える。送れずに残っているものがあれば、はじめのきっかけのままにする */
function present(): void {
  const visit = visitFrom(visitOnReturn(lastSeen(), Date.now()));
  if (visit !== null) record(waiting() ?? visit);
  seenNow();
}

/** 操作のたびに端末へ書かないための間隔 */
const ACTIVITY_EVERY_MS = 60_000;

/** 見えたままのタブでの操作。最後に見ていた時刻が古いままだと、続けて使っている人がほかのタブを開いたときに、戻ってきたと数えてしまう */
function active(): void {
  if (seenInTab === null || Math.abs(Date.now() - seenInTab) >= ACTIVITY_EVERY_MS) present();
}

function visibilityChanged(): void {
  if (document.visibilityState === 'visible') present();
  else seenNow();
}

/** ログアウトしたときに、次の人を前の人の続きとみなさないよう、この端末の記録を消す */
export function forgetVisits(): void {
  forgotten = true;
  stored(() => localStorage.removeItem(LAST_SEEN_KEY));
  stored(() => sessionStorage.removeItem(WAITING_KEY));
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
    for (const type of ACTIVITY) document.removeEventListener(type, active, options);
  };
}
