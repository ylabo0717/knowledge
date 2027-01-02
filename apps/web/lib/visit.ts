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

/** 通知のメールのリンクから開いたページか。ログインの画面へ移されていれば、戻り先（?next=）の印を見る */
function opensFromMail({ searchParams, origin }: URL): boolean {
  if (searchParams.get(MARK) === MAIL) return true;
  const next = searchParams.get('next');
  return (
    next !== null &&
    URL.canParse(next, origin) &&
    new URL(next, origin).searchParams.get(MARK) === MAIL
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
    if (opensFromMail(url)) return 'mail';
    if (URL.canParse(referrer) && new URL(referrer).origin !== url.origin) return 'link';
  }
  return visitOnReturn(lastSeen, now);
}

/** メールの印を外した、いまのページのパス。印がなければ null */
export function withoutMailMark(url: URL): string | null {
  if (url.searchParams.get(MARK) !== MAIL) return null;
  const clean = new URL(url);
  clean.searchParams.delete(MARK);
  return clean.pathname + clean.search + clean.hash;
}
