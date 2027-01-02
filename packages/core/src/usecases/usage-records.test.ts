import { describe, expect, it } from 'vitest';
import type { Viewer } from '../domain/note.js';
import type { UsageRecordSettings } from '../ports/index.js';
import { memorySettingGroup } from './memory-setting-group.js';
import { memorySiteSettings } from './memory-site-settings.js';
import {
  getUsageRecordSettings,
  purgeUsageRecords,
  updateUsageRecordSettings,
  usageRecordSettings,
} from './usage-records.js';

/** UTC ではまだ 25 日だが、日本時間では 26 日の 0 時 30 分 */
const now = new Date('2026-12-26T00:30:00+09:00');
const admin: Viewer = { kind: 'session', userId: 'u-1', role: 'admin' };
const member: Viewer = { ...admin, role: 'member' };
const initial: UsageRecordSettings = { keepSearchWords: true, retentionDays: null };
const strict: UsageRecordSettings = { keepSearchWords: false, retentionDays: 90 };

function setup(stored: UsageRecordSettings | null = null) {
  const { settingGroups, state, audits } = memorySettingGroup('usageRecords', stored);
  const purged: string[] = [];
  const deleteBefore = (table: string) => async (day: string) => {
    purged.push(`${table} < ${day}`);
    return 1;
  };
  const deps = {
    settingGroups,
    siteSettings: memorySiteSettings(),
    clock: { now: () => now },
    usage: {
      deleteBefore: deleteBefore('usage'),
      eraseSearchWords: async () => {
        purged.push('words');
        return 1;
      },
    },
    views: { deleteBefore: deleteBefore('views') },
    stats: { deleteActiveDaysBefore: deleteBefore('activeDays') },
  };
  return { deps, state, audits, purged };
}

describe('利用の記録の設定', () => {
  it('決めるまでは、検索した言葉も含めて期限なく残す', async () => {
    const { deps } = setup();
    expect(await usageRecordSettings(deps)).toEqual(initial);
  });

  it('管理者だけが変えられて、監査ログに残る', async () => {
    const { deps, audits } = setup();
    expect(await getUsageRecordSettings(deps, member)).toBe('forbidden');
    expect(await updateUsageRecordSettings(deps, member, strict, initial)).toEqual({
      kind: 'forbidden',
    });
    expect(await updateUsageRecordSettings(deps, admin, strict, initial)).toEqual({
      kind: 'saved',
      settings: strict,
    });
    expect(await getUsageRecordSettings(deps, admin)).toEqual(strict);
    expect(audits).toEqual([
      {
        actorId: 'u-1',
        action: 'settings.usage_records_changed',
        targetId: null,
        detail: JSON.stringify(strict),
        at: now,
      },
    ]);
  });

  it('見ていた設定と違えば変えない。もう送った設定になっていれば、監査ログを増やさずに保存済みにする', async () => {
    const { deps, audits } = setup(strict);
    const other: UsageRecordSettings = { keepSearchWords: true, retentionDays: 365 };
    expect(await updateUsageRecordSettings(deps, admin, other, initial)).toEqual({
      kind: 'changed',
      current: strict,
    });
    expect(await updateUsageRecordSettings(deps, admin, strict, initial)).toEqual({
      kind: 'saved',
      settings: strict,
    });
    expect(audits).toEqual([]);
  });

  it('読んでから書くまでの間にほかの管理者が変えたら、変えずに最新の設定を返す', async () => {
    const { deps, state } = setup();
    const { update } = deps.settingGroups;
    deps.settingGroups.update = async (...args) => {
      state.stored = { keepSearchWords: true, retentionDays: 1095 };
      return update(...args);
    };
    expect(await updateUsageRecordSettings(deps, admin, strict, initial)).toEqual({
      kind: 'changed',
      current: { keepSearchWords: true, retentionDays: 1095 },
    });
  });
});

describe('purgeUsageRecords', () => {
  it('期限がなく、言葉も残すなら、何も消さない', async () => {
    const { deps, purged } = setup();
    expect(await purgeUsageRecords(deps)).toEqual({ deleted: 0, erasedWords: 0 });
    expect(purged).toEqual([]);
  });

  it('保存期間より前の、人ごとの記録をすべて消す。日は日本時間で数える', async () => {
    const { deps, purged } = setup({ keepSearchWords: true, retentionDays: 90 });
    expect(await purgeUsageRecords(deps)).toEqual({ deleted: 3, erasedWords: 0 });
    expect(purged.toSorted()).toEqual([
      'activeDays < 2026-09-27',
      'usage < 2026-09-27',
      'views < 2026-09-27',
    ]);
  });

  it('言葉を残さないなら、もう残っている言葉も消す', async () => {
    const { deps, purged } = setup({ keepSearchWords: false, retentionDays: null });
    expect(await purgeUsageRecords(deps)).toEqual({ deleted: 0, erasedWords: 1 });
    expect(purged).toEqual(['words']);
  });
});
