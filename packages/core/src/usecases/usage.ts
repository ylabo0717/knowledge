import type { UsageAction, UsageChannel } from '../domain/usage.js';
import type { SecretScanner, UsageEventRepository } from '../ports/index.js';
import { type SiteDayDeps, siteToday } from './site-day.js';
import { type UsageRecordSettingsDeps, usageRecordSettings } from './usage-records.js';

/** 利用の記録が使う接続口。閲覧の記録と同じく、イベントを通さずに自分のテーブルへ直接書く */
export interface UsageDeps extends UsageRecordSettingsDeps, SiteDayDeps {
  usage: Pick<UsageEventRepository, 'record'>;
  secrets: SecretScanner;
}

/**
 * 行動を 1 件記録する。検索した言葉は、設定で残さないと決めているか、秘密情報が見つかるか、調べきれなければ、除いて記録する。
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
    day: (await siteToday(deps)).today,
    ...(action.kind === 'search'
      ? { ...action, q: await wordsToKeep(deps, action.q, userId) }
      : action),
  });
}

async function wordsToKeep(
  deps: UsageDeps,
  q: string | null,
  userId: string | null,
): Promise<string | null> {
  if (q === null || !(await usageRecordSettings(deps)).keepSearchWords) return null;
  // 検査が失敗したときも、調べきれなかったのと同じ。検索したことは残す
  const scan = await deps.secrets.scan(q, userId).catch(() => null);
  return scan?.complete && scan.findings.length === 0 ? q : null;
}
