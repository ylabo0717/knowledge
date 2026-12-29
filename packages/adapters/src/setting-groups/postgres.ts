import {
  type AuditEntry,
  attachmentIdsIn,
  type SettingGroupRepository,
  type SettingGroups,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { and, eq } from 'drizzle-orm';
import { keepAttachments } from '../attachments/postgres.js';
import { auditRow } from '../users/audit-row.js';

const { settingGroups, auditLogs } = schema;

export class PostgresSettingGroupRepository implements SettingGroupRepository {
  constructor(private readonly db: Db) {}

  async get<K extends keyof SettingGroups>(name: K): Promise<SettingGroups[K] | null> {
    const [row] = await this.db
      .select({ value: settingGroups.value })
      .from(settingGroups)
      .where(eq(settingGroups.name, name));
    // 書くのは update だけなので、保存した値はまとまりの型のまま
    return (row?.value as SettingGroups[K] | undefined) ?? null;
  }

  async update<K extends keyof SettingGroups>(
    name: K,
    value: SettingGroups[K],
    base: SettingGroups[K] | null,
    audit: AuditEntry,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const row = { value, updatedAt: audit.at };
      // 照合と書き込みを 1 つの文で行う。ほかの書き込みの途中なら終わるのを待ち、書いたあとの行と比べる
      const written =
        base === null
          ? await tx
              .insert(settingGroups)
              .values({ name, ...row })
              .onConflictDoNothing()
              .returning({ name: settingGroups.name })
          : await tx
              .update(settingGroups)
              .set(row)
              .where(and(eq(settingGroups.name, name), eq(settingGroups.value, base)))
              .returning({ name: settingGroups.name });
      if (written.length === 0) return false;
      if (name === 'siteGuide' && 'texts' in value) {
        const ids = Object.values(value.texts).flatMap((text) => attachmentIdsIn(text.markdown));
        await keepAttachments(tx, ids);
      }
      await tx.insert(auditLogs).values(auditRow(audit));
      return true;
    });
  }
}
