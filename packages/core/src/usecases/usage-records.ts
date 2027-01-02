import { shiftDay } from '../domain/day.js';
import type { Viewer } from '../domain/note.js';
import type {
  Clock,
  NoteViewRepository,
  SettingGroupRepository,
  UsageEventRepository,
  UsageRecordSettings,
  UsageStatsRepository,
} from '../ports/index.js';
import { isAdmin } from './admin.js';
import { type SiteDayDeps, siteToday } from './site-day.js';

/** 決めるまでの設定。使いにくいところを年をまたいで比べられるよう、言葉も含めて期限なく残す。残し方は「利用状況の記録について」の画面でだれでも読める */
const INITIAL: UsageRecordSettings = { keepSearchWords: true, retentionDays: null };

export interface UsageRecordSettingsDeps {
  settingGroups: SettingGroupRepository;
}

/** いま効いている、利用の記録の残し方。記録される人が確かめられるよう、だれにでも見せてよい */
export const usageRecordSettings = async (
  deps: UsageRecordSettingsDeps,
): Promise<UsageRecordSettings> => (await deps.settingGroups.get('usageRecords')) ?? INITIAL;

export async function getUsageRecordSettings(
  deps: UsageRecordSettingsDeps,
  viewer: Viewer,
): Promise<UsageRecordSettings | 'forbidden'> {
  return isAdmin(viewer) ? usageRecordSettings(deps) : 'forbidden';
}

const same = (a: UsageRecordSettings, b: UsageRecordSettings) =>
  a.keepSearchWords === b.keepSearchWords && a.retentionDays === b.retentionDays;

/** changed: base を見たあとにほかの管理者が変えていて、何も変えなかった。current はいまの設定 */
export type UsageRecordSettingsUpdateResult =
  | { kind: 'saved'; settings: UsageRecordSettings }
  | { kind: 'changed'; current: UsageRecordSettings }
  | { kind: 'forbidden' };

/**
 * 利用の記録の残し方を next に変える。base は変える人が見ていた設定で、ログインの設定と同じく、いまの設定と照合する。
 * もう残っている記録は、次の purgeUsageRecords が next に合わせて消す
 */
export async function updateUsageRecordSettings(
  deps: UsageRecordSettingsDeps & { clock: Clock },
  viewer: Viewer,
  next: UsageRecordSettings,
  base: UsageRecordSettings,
): Promise<UsageRecordSettingsUpdateResult> {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  const stored = await deps.settingGroups.get('usageRecords');
  const current = stored ?? INITIAL;
  // もう送った内容になっていれば、もとが違っても成功にする（応答だけが届かなかった保存の送り直し）
  if (same(current, next)) return { kind: 'saved', settings: current };
  if (!same(current, base)) return { kind: 'changed', current };
  const saved = await deps.settingGroups.update('usageRecords', next, stored, {
    actorId: viewer.userId,
    action: 'settings.usage_records_changed',
    targetId: null,
    detail: JSON.stringify(next),
    at: deps.clock.now(),
  });
  if (saved) return { kind: 'saved', settings: next };
  // 読んでから書くまでの間に、ほかの管理者が変えた。いまの設定ともう一度照合する
  return updateUsageRecordSettings(deps, viewer, next, base);
}

/**
 * 残さないと決めた利用の記録を消すジョブ（1 時間ごと）。保存期間を過ぎた、だれが何をしたかの記録（利用の記録・閲覧・使った日）と、
 * 言葉を残さないならもう残っている言葉を消す。設定を変えたあとも、バックアップから戻したあとも、ここで設定に追いつく。
 * だれのものか分からない集計（ノートの日ごとの読まれた数）と、本人の未読の一覧に使う既読は残す
 */
export async function purgeUsageRecords(
  deps: UsageRecordSettingsDeps &
    SiteDayDeps & {
      usage: Pick<UsageEventRepository, 'deleteBefore' | 'eraseSearchWords'>;
      views: Pick<NoteViewRepository, 'deleteBefore'>;
      stats: Pick<UsageStatsRepository, 'deleteActiveDaysBefore'>;
    },
): Promise<{ deleted: number; erasedWords: number }> {
  const { keepSearchWords, retentionDays } = await usageRecordSettings(deps);
  let deleted = 0;
  if (retentionDays !== null) {
    const day = shiftDay((await siteToday(deps)).today, -retentionDays);
    const counts = await Promise.all([
      deps.usage.deleteBefore(day),
      deps.views.deleteBefore(day),
      deps.stats.deleteActiveDaysBefore(day),
    ]);
    deleted = counts.reduce((sum, count) => sum + count, 0);
  }
  return { deleted, erasedWords: keepSearchWords ? 0 : await deps.usage.eraseSearchWords() };
}
