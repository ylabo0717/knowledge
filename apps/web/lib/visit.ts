import { MAIL_VISIT_MARK, type visitSource } from '@knowledge/contract';
import type { InferSchemaOutput } from '@orpc/contract';

/**
 * 利用の記録で、このサービスを開いたことと、そのきっかけを決める。
 * 副作用は持たない。端末に残して API へ送るのは visit-recorder.ts
 */

export type VisitSource = InferSchemaOutput<typeof visitSource>;

/** この時間より長く離れてから戻ったら、もう一度開いたとみなす。同じ用事で続けて見ている間は 1 回と数える */
export const AWAY_MS = 30 * 60 * 1000;

/** lastSeen（最後に見ていた時刻。分からなければ null）から見て、離れていたか。端末の時計を戻したときも、離れていたとみなす */
const wasAway = (lastSeen: number | null, now: number) =>
  lastSeen === null || Math.abs(now - lastSeen) > AWAY_MS;

/** 開いたままのタブに戻ったときの、開いたきっかけ。開いたと数えないなら null */
export const visitOnReturn = (lastSeen: number | null, now: number): VisitSource | null =>
  wasAway(lastSeen, now) ? 'direct' : null;

const [MARK, MAIL] = MAIL_VISIT_MARK;

const isMarked = ({ searchParams }: URL) => searchParams.get(MARK) === MAIL;

const isUnder = (referrer: string, { origin }: URL) =>
  URL.canParse(referrer) && new URL(referrer).origin === origin;

/**
 * 通知のメールのリンクから開いたページか。ログインの画面へ移されていれば、戻り先（?next=）の印を見る。
 * このサービスの中から開いたなら、メールの URL を写した本文のリンクなので、印があっても数えない
 */
function opensFromMail(url: URL, referrer: string): boolean {
  const next = url.searchParams.get('next');
  return (
    (isMarked(url) && !isUnder(referrer, url)) ||
    (next !== null && URL.canParse(next, url.origin) && isMarked(new URL(next, url.origin)))
  );
}

/**
 * ページを読み込んだときの、開いたきっかけ。開いたと数えないなら null。
 * type は PerformanceNavigationTiming のもの。読み込み直しと履歴の移動では、referrer と印が前に開いたときのまま残るので見ない
 */
export function visitOnLoad({
  url,
  referrer,
  type,
  lastSeen,
  now,
}: {
  url: URL;
  referrer: string;
  type: string;
  lastSeen: number | null;
  now: number;
}): VisitSource | null {
  if (type !== 'reload' && type !== 'back_forward') {
    if (opensFromMail(url, referrer)) return 'mail';
    if (URL.canParse(referrer) && !isUnder(referrer, url)) return 'link';
  }
  return visitOnReturn(lastSeen, now);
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
