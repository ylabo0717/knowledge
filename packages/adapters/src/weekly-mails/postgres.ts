import type { WeeklyMailOutcome, WeeklyMailRepository } from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { eq } from 'drizzle-orm';

const { weeklyMails } = schema;

/** 週次のお知らせの記録。通知のモジュールが持つテーブル（weekly_mails）だけを読み書きする */
export class PostgresWeeklyMailRepository implements WeeklyMailRepository {
  constructor(private readonly db: Db) {}

  async list(
    week: string,
  ): Promise<{ recipientId: string; outcome: WeeklyMailOutcome; at: Date }[]> {
    return this.db
      .select({
        recipientId: weeklyMails.recipientId,
        outcome: weeklyMails.outcome,
        at: weeklyMails.recordedAt,
      })
      .from(weeklyMails)
      .where(eq(weeklyMails.week, week));
  }

  async record(
    week: string,
    recipientId: string,
    outcome: WeeklyMailOutcome,
    at: Date,
  ): Promise<void> {
    const result = { week, outcome, recordedAt: at };
    await this.db
      .insert(weeklyMails)
      .values({ recipientId, ...result })
      .onConflictDoUpdate({ target: weeklyMails.recipientId, set: result });
  }
}
