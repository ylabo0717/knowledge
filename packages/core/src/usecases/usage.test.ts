import { describe, expect, it } from 'vitest';
import type { UsageEvent } from '../domain/usage.js';
import type { SecretScan, UsageRecordSettings } from '../ports/index.js';
import { memorySettingGroup } from './memory-setting-group.js';
import { memorySiteSettings } from './memory-site-settings.js';
import { recordUsage } from './usage.js';

/** UTC ではまだ 28 日だが、日本時間では 29 日の 0 時 30 分 */
const now = new Date('2026-11-29T00:30:00+09:00');

function setup(
  scan: () => Promise<SecretScan> = async () => ({ findings: [], complete: true }),
  settings: UsageRecordSettings | null = null,
) {
  const recorded: UsageEvent[] = [];
  const deps = {
    usage: { record: async (event: UsageEvent) => void recorded.push(event) },
    settingGroups: memorySettingGroup('usageRecords', settings).settingGroups,
    secrets: { scan },
    siteSettings: memorySiteSettings(),
    clock: { now: () => now },
  };
  return { deps, recorded };
}

const finding = { ruleId: 'r', description: '秘密の値', line: 1, excerpt: 'abcd…' };

const search = {
  id: 'e-1',
  userId: 'u-1',
  channel: 'web',
  action: { kind: 'search', q: '有給の申請', place: 'page', results: 3 },
} as const;

describe('recordUsage', () => {
  it('行動した人と経路に、日本時間の日を付けて記録する', async () => {
    const { deps, recorded } = setup();
    await recordUsage(deps, search);
    expect(recorded).toEqual([
      {
        id: 'e-1',
        userId: 'u-1',
        channel: 'web',
        day: '2026-11-29',
        kind: 'search',
        q: '有給の申請',
        place: 'page',
        results: 3,
      },
    ]);
  });

  it.each<[string, () => Promise<SecretScan>]>([
    ['秘密情報が見つかった', async () => ({ findings: [finding], complete: true })],
    ['調べきれなかった', async () => ({ findings: [], complete: false })],
    ['検査が失敗した', () => Promise.reject(new Error('検査を起動できない'))],
  ])('検索した言葉から%sときは、言葉を除いて記録する', async (_, scan) => {
    const { deps, recorded } = setup(scan);
    await recordUsage(deps, search);
    expect(recorded).toMatchObject([{ kind: 'search', q: null, results: 3 }]);
  });

  it('検索した言葉を残さない設定なら、言葉を除いて記録する', async () => {
    const { deps, recorded } = setup(undefined, { keepSearchWords: false, retentionDays: null });
    await recordUsage(deps, search);
    expect(recorded).toMatchObject([{ kind: 'search', q: null, results: 3 }]);
  });
});
