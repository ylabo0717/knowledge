import type {
  AuditEntry,
  DueWebhook,
  SecretCipher,
  Webhook,
  WebhookClaim,
  WebhookFailure,
  WebhookRepository,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { and, desc, eq, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { isUuid } from '../ids/uuidv7.js';
import { auditRow } from '../users/audit-row.js';
import { newWebhookSecret } from './secret.js';

const { auditLogs, webhooks } = schema;

const columns = {
  id: webhooks.id,
  url: webhooks.url,
  createdAt: webhooks.createdAt,
  lastDeliveredAt: webhooks.lastDeliveredAt,
  attempts: webhooks.attempts,
  lastError: webhooks.lastError,
  nextAttemptAt: webhooks.nextAttemptAt,
};

/** last_error（text）を中核の分類にする。書くのは recordFailed だけなので、形は確かめない */
const toWebhook = (row: Omit<Webhook, 'lastError'> & { lastError: string | null }): Webhook => ({
  ...row,
  lastError: row.lastError as WebhookFailure | null,
});

/** 交換する前の値のうち、まだ使うもの */
const unexpired = (secrets: { secret: string; until: string }[], now: Date) =>
  secrets.filter(({ until }) => new Date(until) > now);

/** seq までの変更をまだ知らせ終えていないか */
const notDelivered = (seq: number) =>
  or(isNull(webhooks.deliveredSeq), lt(webhooks.deliveredSeq, seq));

/** Webhook の送り先。外部連携のモジュールが持つテーブル webhooks を読み書きし、足す・消すときは監査ログも同じトランザクションで書く。署名に使う秘密の値は cipher で暗号化する */
export class PostgresWebhookRepository implements WebhookRepository {
  constructor(
    private readonly db: Db,
    private readonly cipher: SecretCipher,
  ) {}

  async list(): Promise<Webhook[]> {
    const rows = await this.db
      .select(columns)
      .from(webhooks)
      .orderBy(desc(webhooks.createdAt), desc(webhooks.id));
    return rows.map(toWebhook);
  }

  async create(
    webhook: { id: string; url: string; createdBy: string; createdAt: Date },
    audit: AuditEntry,
  ): Promise<{ webhook: Webhook; secret: string }> {
    const secret = newWebhookSecret();
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(webhooks)
        .values({ ...webhook, secret: this.cipher.seal(secret) })
        .returning(columns);
      if (!row) throw new Error(`Webhook ${webhook.id} を書けなかった`);
      await tx.insert(auditLogs).values(auditRow(audit));
      return { webhook: toWebhook(row), secret };
    });
  }

  async rotateSecret(
    id: string,
    { now, previousUntil }: { now: Date; previousUntil: Date },
    audit: (url: string) => AuditEntry,
  ): Promise<{ webhook: Webhook; secret: string; previousUntil: Date | null } | null> {
    if (!isUuid(id)) return null;
    const secret = newWebhookSecret();
    return this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select({
          ...columns,
          secret: webhooks.secret,
          previousSecrets: webhooks.previousSecrets,
        })
        .from(webhooks)
        .where(eq(webhooks.id, id))
        .for('update');
      if (!locked) return null;
      const { secret: current, previousSecrets: before, ...row } = locked;
      const readable = this.cipher.open(current) !== null;
      const previousSecrets = [
        ...(readable ? [{ secret: current, until: previousUntil.toISOString() }] : []),
        ...unexpired(before, now),
      ];
      // 値を読めずに止まっていた送り先は、再送の時刻を待たずに送る
      const resume = !readable && row.nextAttemptAt !== null ? { nextAttemptAt: now } : {};
      await tx
        .update(webhooks)
        .set({ secret: this.cipher.seal(secret), previousSecrets, ...resume })
        .where(eq(webhooks.id, id));
      await tx.insert(auditLogs).values(auditRow(audit(row.url)));
      return {
        webhook: toWebhook({ ...row, ...resume }),
        secret,
        // 新しい順に並ぶので、いちばん早い期限は最後にある
        previousUntil: readable ? new Date(previousSecrets.at(-1)?.until ?? previousUntil) : null,
      };
    });
  }

  async delete(id: string, audit: (url: string) => AuditEntry): Promise<void> {
    if (!isUuid(id)) return;
    await this.db.transaction(async (tx) => {
      const [deleted] = await tx
        .delete(webhooks)
        .where(eq(webhooks.id, id))
        .returning({ url: webhooks.url });
      if (deleted) await tx.insert(auditLogs).values(auditRow(audit(deleted.url)));
    });
  }

  async retry(id: string, now: Date): Promise<boolean> {
    if (!isUuid(id)) return false;
    const at = sql`${now.toISOString()}::timestamptz`;
    // 待っていない送り先（null か、もう来た時刻）は、そのままの値を書いて、あるかどうかだけを返す
    const rows = await this.db
      .update(webhooks)
      .set({
        nextAttemptAt: sql`case when ${webhooks.nextAttemptAt} > ${at} then ${at} else ${webhooks.nextAttemptAt} end`,
      })
      .where(eq(webhooks.id, id))
      .returning({ id: webhooks.id });
    return rows.length > 0;
  }

  async claimDue(latestSeq: number, now: Date, until: Date): Promise<DueWebhook[]> {
    // 1 つの文で選んで印を付ける。同時に呼ばれると、あとの文は行のロックを待ってから条件を確かめ直すので、同じ送り先を取らない
    const rows = await this.db
      .update(webhooks)
      .set({ sendingUntil: until })
      .where(
        and(
          notDelivered(latestSeq),
          or(isNull(webhooks.nextAttemptAt), lte(webhooks.nextAttemptAt, now)),
          or(isNull(webhooks.sendingUntil), lte(webhooks.sendingUntil, now)),
        ),
      )
      .returning({
        id: webhooks.id,
        url: webhooks.url,
        secret: webhooks.secret,
        previousSecrets: webhooks.previousSecrets,
        attempts: webhooks.attempts,
      });
    return rows.map(({ secret, previousSecrets, ...row }) => {
      const current = this.cipher.open(secret);
      if (current === null) return { ...row, claimedUntil: until, secrets: null };
      const previous = unexpired(previousSecrets, now)
        .map((p) => this.cipher.open(p.secret))
        .filter((opened) => opened !== null);
      return { ...row, claimedUntil: until, secrets: [current, ...previous] };
    });
  }

  async recordDelivered({ id, claimedUntil }: WebhookClaim, seq: number, at: Date): Promise<void> {
    if (!isUuid(id)) return;
    await this.db
      .update(webhooks)
      .set({
        // greatest は null を無視するので、まだ一度も届いていなければ seq になる
        deliveredSeq: sql`greatest(${webhooks.deliveredSeq}, ${seq})`,
        lastDeliveredAt: at,
        attempts: 0,
        nextAttemptAt: null,
        lastError: null,
        sendingUntil: sql`nullif(${webhooks.sendingUntil}, ${claimedUntil.toISOString()}::timestamptz)`,
      })
      .where(eq(webhooks.id, id));
  }

  async recordFailed(
    { id, claimedUntil }: WebhookClaim,
    seq: number,
    failure: { attempts: number; reason: WebhookFailure; nextAttemptAt: Date },
  ): Promise<void> {
    if (!isUuid(id)) return;
    const mine = and(eq(webhooks.id, id), eq(webhooks.sendingUntil, claimedUntil));
    await this.db
      .update(webhooks)
      .set({
        attempts: failure.attempts,
        lastError: failure.reason,
        nextAttemptAt: failure.nextAttemptAt,
        sendingUntil: null,
      })
      .where(and(mine, notDelivered(seq)));
    // ほかの送信が知らせ終えていて失敗を残さなかったときも、次の変更を待たせないよう、送っている途中は終える
    await this.db.update(webhooks).set({ sendingUntil: null }).where(mine);
  }
}
