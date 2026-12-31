import type {
  OperationOutcome,
  OperationRequest,
  OperationRequestRepository,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { and, eq, exists, gt, isNull, lte, sql } from 'drizzle-orm';
import { isUuid, uuidV7Ids } from '../ids/uuidv7.js';

const { operationRequests, apiTokens } = schema;

/** トークンからの依頼の保存。認証のモジュールが持つテーブル（operation_requests）を読み書きし、依頼したトークンを読む */
export class PostgresOperationRequestRepository implements OperationRequestRepository {
  constructor(private readonly db: Db) {}

  async create(
    { input, ...request }: Parameters<OperationRequestRepository['create']>[0],
    limit: number,
  ): Promise<OperationRequest | null> {
    const id = await this.db.transaction(async (tx) => {
      // 同じ依頼が同時に届いても 2 つ作らないよう、トークンごとに 1 件ずつ進める
      await tx.select().from(apiTokens).where(eq(apiTokens.id, request.tokenId)).for('update');
      const [waiting] = await tx
        .select({ id: operationRequests.id })
        .from(operationRequests)
        .where(
          and(
            eq(operationRequests.tokenId, request.tokenId),
            eq(operationRequests.operation, request.operation),
            sql`${operationRequests.input} = ${JSON.stringify(input)}::jsonb`,
            eq(operationRequests.state, 'pending'),
            gt(operationRequests.expiresAt, request.createdAt),
          ),
        )
        .limit(1);
      if (waiting) return waiting.id;
      const kept = await tx.$count(
        operationRequests,
        eq(operationRequests.tokenId, request.tokenId),
      );
      if (kept >= limit) return null;
      const newId = uuidV7Ids.newId();
      await tx.insert(operationRequests).values({ id: newId, input, ...request });
      return newId;
    });
    if (id === null) return null;
    const created = await this.find(request.userId, id);
    if (created === null) throw new Error('作った依頼がない');
    return created;
  }

  async find(userId: string, id: string): Promise<OperationRequest | null> {
    if (!isUuid(id)) return null;
    const [row] = await this.db
      .select({
        request: operationRequests,
        token: { id: apiTokens.id, name: apiTokens.name, revokedAt: apiTokens.revokedAt },
      })
      .from(operationRequests)
      .innerJoin(apiTokens, eq(apiTokens.id, operationRequests.tokenId))
      .where(and(eq(operationRequests.id, id), eq(operationRequests.userId, userId)));
    if (!row) return null;
    const { tokenId: _, state, outcome, ...request } = row.request;
    return {
      ...request,
      token: row.token,
      // outcome は finish が書いたものだけ
      saved:
        state === 'succeeded' || state === 'failed' ? (outcome as OperationOutcome) : { state },
    };
  }

  async cancel(id: string): Promise<void> {
    if (!isUuid(id)) return;
    await this.db
      .update(operationRequests)
      .set({ state: 'cancelled' })
      .where(and(eq(operationRequests.id, id), eq(operationRequests.state, 'pending')));
  }

  async start(id: string, now: Date): Promise<boolean> {
    if (!isUuid(id)) return false;
    const started = await this.db
      .update(operationRequests)
      .set({ state: 'running' })
      .where(
        and(
          eq(operationRequests.id, id),
          eq(operationRequests.state, 'pending'),
          gt(operationRequests.expiresAt, now),
          exists(
            this.db
              .select({ id: apiTokens.id })
              .from(apiTokens)
              .where(and(eq(apiTokens.id, operationRequests.tokenId), isNull(apiTokens.revokedAt))),
          ),
        ),
      )
      .returning({ id: operationRequests.id });
    return started.length === 1;
  }

  async finish(id: string, outcome: OperationOutcome): Promise<void> {
    if (!isUuid(id)) return;
    await this.db
      .update(operationRequests)
      .set({ state: outcome.state, outcome })
      .where(and(eq(operationRequests.id, id), eq(operationRequests.state, 'running')));
  }

  async deleteCreatedBefore(before: Date): Promise<number> {
    const deleted = await this.db
      .delete(operationRequests)
      .where(lte(operationRequests.createdAt, before))
      .returning({ id: operationRequests.id });
    return deleted.length;
  }
}
