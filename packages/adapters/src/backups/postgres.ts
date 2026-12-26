import type { BackupMonitor } from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';

const { lastBackup } = schema;

/** deploy/backup.sh が書き終えたときに残す日時を読む */
export class PostgresBackupMonitor implements BackupMonitor {
  constructor(private readonly db: Db) {}

  async lastCompletedAt(): Promise<Date | null> {
    const [last] = await this.db.select().from(lastBackup);
    return last?.completedAt ?? null;
  }
}
