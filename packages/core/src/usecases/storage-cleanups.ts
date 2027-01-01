import type {
  AttachmentRepository,
  Clock,
  LinkCardRepository,
  ObjectStorage,
  StorageCleanupRepository,
  UserRepository,
} from '../ports/index.js';
import type { Stoppable } from './stoppable.js';

/** 置く前の予約の期限。置いてから登録するまでに、これより長くかかることはまずない */
export const REGISTRATION_LIMIT_MS = 60 * 60 * 1000;
/** 回収できなかった予約を、また試すまでの時間。10 分ごとのジョブの次の回に間に合わせる */
const RETRY_AFTER_MS = 5 * 60 * 1000;

const later = (at: Date, ms: number) => new Date(at.getTime() + ms);

/**
 * 実体をストレージに置いてから register で DB に登録する。登録されないまま残った実体をジョブ（cleanUpStorage）が見つけられるよう、
 * 置く前に予約を書く。予約は、register が登録と同じトランザクションで消す。
 * register が false（回収が先に始まった）なら例外にする。画像の競合は回収を予約して conflict を返す
 */
export async function putAndRegister(
  deps: { storage: ObjectStorage; storageCleanups: StorageCleanupRepository; clock: Clock },
  object: { storageKey: string; bytes: Uint8Array; contentType: string },
  register: () => Promise<boolean | 'conflict'>,
): Promise<undefined | 'conflict'> {
  const { storageKey, bytes, contentType } = object;
  await deps.storageCleanups.reserve(storageKey, later(deps.clock.now(), REGISTRATION_LIMIT_MS));
  await deps.storage.put(storageKey, bytes, contentType);
  const result = await register();
  if (result === true) return;
  // 回収のあとに置き終えたかもしれないので、もう一度回収させる
  await deps.storageCleanups.reserve(storageKey, deps.clock.now());
  if (result === 'conflict') return result;
  throw new Error(`${storageKey} の登録が、置く前の予約の期限に間に合わなかった`);
}

export interface CleanUpStorageResult {
  /** 実体を消した数 */
  removed: number;
  /** 消せなかったもの。次の回にまた試す */
  failed: { storageKey: string; error: unknown }[];
}

/**
 * 期限の来た予約の実体をストレージから消す（ジョブ処理が 10 分ごとに呼ぶ）。
 * 参照中の実体に予約は残らないはずだが、消すと戻せないので、消す前に確かめ、参照中なら予約だけを消す。
 * 行をロックしたままストレージを呼ばない。コミットの前に止まるとロックだけが外れ、消えた実体を登録できてしまうため、先に claimDue で取って確定する
 */
export async function cleanUpStorage(
  deps: {
    storageCleanups: StorageCleanupRepository;
    attachments: AttachmentRepository;
    users: UserRepository;
    linkCards: Pick<LinkCardRepository, 'usesStorageKey'>;
    storage: ObjectStorage;
    clock: Clock;
  } & Stoppable,
): Promise<CleanUpStorageResult> {
  const result: CleanUpStorageResult = { removed: 0, failed: [] };
  const now = deps.clock.now();
  while (!deps.stopping?.aborted) {
    const storageKey = await deps.storageCleanups.claimDue(now, later(now, RETRY_AFTER_MS));
    if (storageKey === null) break;
    try {
      const inUse =
        (await deps.attachments.usesStorageKey(storageKey)) ||
        (await deps.users.usesStorageKey(storageKey)) ||
        (await deps.linkCards.usesStorageKey(storageKey));
      if (!inUse) await deps.storage.delete(storageKey);
      await deps.storageCleanups.release(storageKey);
      if (!inUse) result.removed++;
    } catch (error) {
      result.failed.push({ storageKey, error });
    }
  }
  return result;
}
