import { MAIL_VISIT_MARK, type visitSource } from '@knowledge/contract';
import type { InferSchemaOutput } from '@orpc/contract';

/**
 * 利用の記録で、このサービスを開いたことと、そのきっかけを決める。副作用は持たない。API へ送るのは visit-recorder.ts。
 * 続けて使っている途中の direct も送る。30 分以内の続きを 1 回と数えるのは、ほかのタブや端末での行動も分かる集計の側で行う
 */

export type VisitSource = InferSchemaOutput<typeof visitSource>;

/** この時間より長く操作のなかったタブをまた使ったら、もう一度開いたとみなす */
export const AWAY_MS = 30 * 60 * 1000;

const [MARK, MAIL] = MAIL_VISIT_MARK;

const isMarked = ({ searchParams }: URL) => searchParams.get(MARK) === MAIL;

export const isLogin = (pathname: string) => pathname.split('/')[1] === 'login';

/**
 * ページを読み込んだときの、開いたきっかけ。使っている途中で、このサービスの中から開いたなら null。
 * type は PerformanceNavigationTiming のもの。読み込み直しと履歴の移動では、referrer と印が前に開いたときのまま残るので見ない
 */
export function visitOnLoad({
  url,
  referrer,
  type,
}: {
  url: URL;
  referrer: string;
  type: string;
}): VisitSource | null {
  if (type === 'reload' || type === 'back_forward') return 'direct';
  // メールのリンクからログインの画面へ移されていれば、印は戻り先（?next=）にある
  const next = url.searchParams.get('next');
  if (next !== null && URL.canParse(next, url.origin) && isMarked(new URL(next, url.origin))) {
    return 'mail';
  }
  // 中のリンクを新しいタブで開いたことも分かるよう、画面のリンクには noreferrer を付けない（外へは next.config.ts の Referrer-Policy が送らない）
  const from = URL.canParse(referrer) ? new URL(referrer) : null;
  if (from?.origin === url.origin) {
    // ログインの前後は、ログアウトしたあとの別の人かもしれない。印があっても、メールの URL を写した本文のリンクなので数えない
    return isLogin(url.pathname) || isLogin(from.pathname) ? 'direct' : null;
  }
  if (isMarked(url)) return 'mail';
  return from === null ? 'direct' : 'link';
}

/**
 * まだ送っていない held を、あとから分かったきっかけ next に替えるか。ログアウトしたあとの direct が残ったタブで、メールやほかのサイトの
 * リンクから開き直すことがある。SSO のサイトから戻ったときも link になるので、link に替えるのは、リンクからログインの画面へ
 * 移されたときだけにする（SSO に失敗して戻ったときは ?sso= が付く）
 */
export function replacesHeld(held: VisitSource, next: VisitSource, url: URL): boolean {
  if (next === 'mail') return held !== 'mail';
  return (
    next === 'link' && held === 'direct' && isLogin(url.pathname) && !url.searchParams.has('sso')
  );
}

/** メールの印を外した、いまのページのパス。印がなければ null */
export function withoutMailMark(url: URL): string | null {
  if (!isMarked(url)) return null;
  const clean = new URL(url);
  clean.searchParams.delete(MARK);
  return clean.pathname + clean.search + clean.hash;
}

/**
 * メールのリンクで開く画面（ノート・マイページ・設定）の、ログインのあとに戻る先。via はその画面のクエリの値。
 * 印を残さないと、画面が動き出す前にログインの画面へ移った遅い端末で、メールから来たことが分からなくなる
 */
export function keepMailMark(path: string, via: string | string[] | undefined): string {
  if (via !== MAIL) return path;
  return `${path}${path.includes('?') ? '&' : '?'}${MARK}=${MAIL}`;
}
