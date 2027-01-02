import type { usageEvent } from '@knowledge/contract';
import type { InferSchemaInput } from '@orpc/contract';
import { browserApi } from './api';
import { renameHere } from './pending-move';
import { newUsageId } from './usage-recorder';
import { type VisitSource, visitOnLoad, visitOnReturn, withoutMailMark } from './visit';
import { WITHOUT_LOGIN } from './without-login';

type Visit = Extract<InferSchemaInput<typeof usageEvent>, { kind: 'visit' }>;

/** 最後に見ていた時刻。どのタブで見ていても 1 つ */
const LAST_SEEN_KEY = 'knowledge:last-seen';
/** まだ送れていない、開いたこと。ログインしてから送る。このタブだけのもので、数えないと決めたなら null */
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

function lastSeen(): number | null {
  const at = stored(() => localStorage.getItem(LAST_SEEN_KEY));
  return at === null ? seenInTab : Number(at);
}

function seenNow(): void {
  seenInTab = Date.now();
  stored(() => localStorage.setItem(LAST_SEEN_KEY, String(seenInTab)));
}

const wait = (visit: Visit | null) =>
  stored(() => sessionStorage.setItem(WAITING_KEY, JSON.stringify(visit)));

/** 送れずに残っている、開いたこと。残っていなければ undefined */
function takeWaiting(): Visit | null | undefined {
  const waiting = stored(() => sessionStorage.getItem(WAITING_KEY));
  if (waiting === null) return undefined;
  stored(() => sessionStorage.removeItem(WAITING_KEY));
  return JSON.parse(waiting);
}

const visitFrom = (from: VisitSource | null): Visit | null =>
  from && { id: newUsageId(), kind: 'visit', from };

/** ログインが切れていたら、ログインし直したあとの読み込みで送り直す。同じ ID なので、届いていても 1 件のまま */
function send(visit: Visit | null): void {
  if (visit === null) return;
  browserApi.recordUsage(visit, { context: { keepalive: true } }).catch(() => void wait(visit));
}

/** ログインしていなくても開ける画面では、まだ送れない。SSO から戻ったときに、ほかのサイトから来たと数え直さないよう、数えないことも残す */
const canSend = () => !WITHOUT_LOGIN.includes(window.location.pathname);

function loaded(): void {
  const waiting = takeWaiting();
  const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  const visit =
    waiting !== undefined
      ? waiting
      : visitFrom(
          visitOnLoad({
            url: new URL(window.location.href),
            referrer: document.referrer,
            type: navigation?.type ?? 'navigate',
            lastSeen: lastSeen(),
            now: Date.now(),
          }),
        );
  if (canSend()) send(visit);
  else wait(visit);
  seenNow();
}

/**
 * このサービスを開いたことを記録し続ける。返す関数を呼ぶとやめる。
 * メールの印は、URL を写してほかの人に渡したときにもメールから来たと数えないよう外す。Next.js が URL の変化を受け取れるのは
 * 最初の画面を組み終えたあとなので、少し待ってから外す
 */
export function recordVisits(): () => void {
  loaded();
  const unmark = setTimeout(() => {
    const path = withoutMailMark(new URL(window.location.href));
    if (path !== null) renameHere(path);
  });
  const onVisibility = () => {
    if (document.visibilityState === 'visible' && canSend()) {
      send(visitFrom(visitOnReturn(lastSeen(), Date.now())));
    }
    seenNow();
  };
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    clearTimeout(unmark);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
