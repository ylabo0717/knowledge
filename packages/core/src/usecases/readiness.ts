import type { Clock, EventOutbox, JobMonitor, ObjectStorage } from '../ports/index.js';

/** 利用者に応えられない部分。processing は公開・検索・通知の裏で動くジョブ処理、events はイベントの配信 */
export type UnreadyPart = 'database' | 'storage' | 'processing' | 'events';

/** 使えない部分と、分かればその元のエラー */
export interface Unready {
  part: UnreadyPart;
  error?: unknown;
}

export interface ReadinessDeps {
  storage: Pick<ObjectStorage, 'get'>;
  outbox: Pick<EventOutbox, 'oldestDueAt'>;
  jobs: JobMonitor;
  clock: Clock;
}

/**
 * ジョブが終わらない・配る時刻の来たイベントが残るのを、止まったとみなすまでの時間。ジョブは毎分、配信は毎秒動くので、
 * 入れ替えの再起動や一時的な混雑では知らせず、止まったままなら知らせる長さにする
 */
const STALLED_MS = 5 * 60_000;

/** ストレージの読み取りを試すキー。実体はない。head はバケットがないことを「ファイルがない」と区別できないので、get で読む */
const PROBE_KEY = 'readiness-probe';

/**
 * 利用者に応えられる状態かを、実際に使って確かめる。使えない部分を返し、空なら応えられる。
 * 起動したばかりでジョブが 1 度も終わっていなければ、まだ応えられないとみなす
 */
export async function checkReadiness(deps: ReadinessDeps): Promise<Unready[]> {
  const stalled = (since: Date) => deps.clock.now().getTime() - since.getTime() > STALLED_MS;
  const [stored, dueAt, completedAt] = await Promise.allSettled([
    deps.storage.get(PROBE_KEY),
    deps.outbox.oldestDueAt(deps.clock.now()),
    deps.jobs.lastCompletedAt(),
  ]);
  const unready: Unready[] = [];
  if (stored.status === 'rejected') unready.push({ part: 'storage', error: stored.reason });
  // どちらも DB を読むので、読めなければ DB の失敗とし、ジョブ処理の状態は決めない
  const unread = [dueAt, completedAt].find((result) => result.status === 'rejected');
  if (unread !== undefined) return [...unready, { part: 'database', error: unread.reason }];
  if (dueAt.status === 'fulfilled' && dueAt.value !== null && stalled(dueAt.value)) {
    unready.push({ part: 'events' });
  }
  if (completedAt.status === 'fulfilled') {
    if (completedAt.value === null || stalled(completedAt.value)) {
      unready.push({ part: 'processing' });
    }
  }
  return unready;
}
