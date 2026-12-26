import type { UsageAction, UsageChannel } from '../domain/usage.js';
import { tokyoDay } from '../domain/view.js';
import type { Clock, SecretScanner, UsageEventRepository } from '../ports/index.js';

/** 利用の記録が使う接続口。閲覧の記録と同じく、イベントを通さずに自分のテーブルへ直接書く */
export interface UsageDeps {
  usage: UsageEventRepository;
  secrets: SecretScanner;
  clock: Clock;
}

/**
 * 行動を 1 件記録する。検索した言葉に秘密情報が見つかるか、調べきれなければ、言葉を除いて記録する。
 * noteId のノートがあるか、読めるかは確かめない。数えるだけで、返すものがない
 */
export async function recordUsage(
  deps: UsageDeps,
  event: { id: string; userId: string | null; channel: UsageChannel; action: UsageAction },
): Promise<void> {
  const { id, userId, channel, action } = event;
  await deps.usage.record({
    id,
    userId,
    channel,
    day: tokyoDay(deps.clock.now()),
    ...(action.kind === 'search' ? { ...action, q: await withoutSecrets(deps, action.q) } : action),
  });
}

async function withoutSecrets(deps: UsageDeps, q: string | null): Promise<string | null> {
  if (q === null) return null;
  // 検査が失敗したときも、調べきれなかったのと同じ。検索したことは残す
  const scan = await deps.secrets.scan(q).catch(() => null);
  return scan?.complete && scan.findings.length === 0 ? q : null;
}
