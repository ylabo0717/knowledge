import type { AuditEntry } from '../domain/audit.js';
import type { SettingGroupRepository, SettingGroups } from '../ports/index.js';

/** テスト用に、変える設定のまとまり（name）を 1 つと、読むだけのまとまり（others）を持つ。監査ログは audits に足す */
export function memorySettingGroup<K extends keyof SettingGroups>(
  name: K,
  initial: SettingGroups[K] | null,
  others: Partial<SettingGroups> = {},
) {
  const state = { stored: initial };
  const audits: AuditEntry[] = [];
  const settingGroups = {
    get: async (group: keyof SettingGroups) =>
      group === name ? state.stored : (others[group] ?? null),
    update: async (
      _name: K,
      value: SettingGroups[K],
      base: SettingGroups[K] | null,
      audit: AuditEntry,
    ) => {
      if (JSON.stringify(state.stored) !== JSON.stringify(base)) return false;
      state.stored = value;
      audits.push(audit);
      return true;
    },
  };
  return { settingGroups: settingGroups as unknown as SettingGroupRepository, state, audits };
}
