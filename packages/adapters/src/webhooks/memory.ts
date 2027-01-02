import type {
  AuditEntry,
  DueWebhook,
  Webhook,
  WebhookClaim,
  WebhookFailure,
  WebhookRepository,
} from '@knowledge/core';
import { uuidV7Ids } from '../ids/uuidv7.js';
import type { MemoryUserRepository } from '../users/memory.js';
import { newWebhookSecret } from './secret.js';

type Row = Webhook & {
  secret: string;
  previous: { secret: string; until: Date }[];
  deliveredSeq: number | null;
  sendingUntil: Date | null;
};

const toWebhook = ({
  secret: _,
  previous: __,
  deliveredSeq: ___,
  sendingUntil: ____,
  ...webhook
}: Row): Webhook => webhook;

/** メモリーに持つ Webhook の送り先。監査ログは users の audits に書く */
export class MemoryWebhookRepository implements WebhookRepository {
  private readonly rows = new Map<string, Row>();

  constructor(private readonly users: MemoryUserRepository) {}

  async list(): Promise<Webhook[]> {
    return [...this.rows.values()]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
      .map(toWebhook);
  }

  async create(
    { id, url, createdAt }: { id: string; url: string; createdBy: string; createdAt: Date },
    audit: AuditEntry,
  ): Promise<{ webhook: Webhook; secret: string }> {
    const row: Row = {
      id,
      url,
      createdAt,
      lastDeliveredAt: null,
      attempts: 0,
      lastError: null,
      nextAttemptAt: null,
      secret: newWebhookSecret(),
      previous: [],
      deliveredSeq: null,
      sendingUntil: null,
    };
    this.rows.set(id, row);
    this.users.audits.push({ id: uuidV7Ids.newId(), ...audit });
    return { webhook: toWebhook(row), secret: row.secret };
  }

  async rotateSecret(
    id: string,
    { now, previousUntil }: { now: Date; previousUntil: Date },
    audit: (url: string) => AuditEntry,
  ): Promise<{ webhook: Webhook; secret: string; previousUntil: Date | null } | null> {
    const row = this.rows.get(id);
    if (row === undefined) return null;
    row.previous = [
      { secret: row.secret, until: previousUntil },
      ...row.previous.filter(({ until }) => until > now),
    ];
    row.secret = newWebhookSecret();
    this.users.audits.push({ id: uuidV7Ids.newId(), ...audit(row.url) });
    return {
      webhook: toWebhook(row),
      secret: row.secret,
      previousUntil: row.previous.at(-1)?.until ?? previousUntil,
    };
  }

  async delete(id: string, audit: (url: string) => AuditEntry): Promise<void> {
    const row = this.rows.get(id);
    if (row === undefined) return;
    this.rows.delete(id);
    this.users.audits.push({ id: uuidV7Ids.newId(), ...audit(row.url) });
  }

  async retry(id: string, now: Date): Promise<boolean> {
    const row = this.rows.get(id);
    if (row === undefined) return false;
    if (row.nextAttemptAt !== null && row.nextAttemptAt > now) row.nextAttemptAt = now;
    return true;
  }

  async claimDue(latestSeq: number, now: Date, until: Date): Promise<DueWebhook[]> {
    const due = [...this.rows.values()].filter(
      ({ deliveredSeq, nextAttemptAt, sendingUntil }) =>
        (deliveredSeq === null || deliveredSeq < latestSeq) &&
        (nextAttemptAt === null || nextAttemptAt <= now) &&
        (sendingUntil === null || sendingUntil <= now),
    );
    for (const row of due) row.sendingUntil = until;
    return due.map(({ id, url, secret, previous, attempts }) => ({
      id,
      claimedUntil: until,
      url,
      secrets: [secret, ...previous.filter((p) => p.until > now).map((p) => p.secret)],
      attempts,
    }));
  }

  async recordDelivered({ id, claimedUntil }: WebhookClaim, seq: number, at: Date): Promise<void> {
    const row = this.rows.get(id);
    if (row === undefined) return;
    row.deliveredSeq = Math.max(row.deliveredSeq ?? 0, seq);
    row.lastDeliveredAt = at;
    row.attempts = 0;
    row.lastError = null;
    row.nextAttemptAt = null;
    if (row.sendingUntil?.getTime() === claimedUntil.getTime()) row.sendingUntil = null;
  }

  async recordFailed(
    { id, claimedUntil }: WebhookClaim,
    seq: number,
    {
      attempts,
      reason,
      nextAttemptAt,
    }: { attempts: number; reason: WebhookFailure; nextAttemptAt: Date },
  ): Promise<void> {
    const row = this.rows.get(id);
    if (row?.sendingUntil?.getTime() !== claimedUntil.getTime()) return;
    row.sendingUntil = null;
    if (row.deliveredSeq !== null && row.deliveredSeq >= seq) return;
    row.attempts = attempts;
    row.lastError = reason;
    row.nextAttemptAt = nextAttemptAt;
  }
}
