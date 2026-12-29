import { isDeepStrictEqual } from 'node:util';
import {
  type AuditEntry,
  attachmentIdsIn,
  type SettingGroupRepository,
  type SettingGroups,
} from '@knowledge/core';
import { uuidV7Ids } from '../ids/uuidv7.js';
import type { MemoryUserRepository } from '../users/memory.js';

/** テスト用。監査ログは users に書く */
export class MemorySettingGroupRepository implements SettingGroupRepository {
  private readonly groups: Partial<SettingGroups> = {};

  constructor(private readonly users: MemoryUserRepository) {}

  async get<K extends keyof SettingGroups>(name: K): Promise<SettingGroups[K] | null> {
    return structuredClone(this.groups[name]) ?? null;
  }

  async update<K extends keyof SettingGroups>(
    name: K,
    value: SettingGroups[K],
    base: SettingGroups[K] | null,
    audit: AuditEntry,
  ): Promise<boolean> {
    if (!isDeepStrictEqual(this.groups[name] ?? null, base)) return false;
    this.groups[name] = structuredClone(value);
    if (name === 'siteGuide' && 'texts' in value) {
      const ids = Object.values(value.texts).flatMap((text) => attachmentIdsIn(text.markdown));
      for (const file of ids) this.users.storageCleanups.unusedSince.delete(file);
    }
    this.users.audits.push({ id: uuidV7Ids.newId(), ...audit });
    return true;
  }
}
