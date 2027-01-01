import {
  type OperationOutcome,
  type OperationRequest,
  type OperationRequestRepository,
  operationRequestState,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { and, desc, eq, gt, isNull, lte, sql } from 'drizzle-orm';
import { isUuid, uuidV7Ids } from '../ids/uuidv7.js';

const { operationRequests, apiTokens } = schema;

/** 依頼に付ける、依頼したトークンの列 */
const TOKEN = { id: apiTokens.id, name: apiTokens.name, revokedAt: apiTokens.revokedAt };

function toRequest({
  request: { tokenId: _, state, outcome, ...request },
  token,
}: {
  request: typeof operationRequests.$inferSelect;
  token: OperationRequest['token'];
}): OperationRequest {
  return {
    ...request,
    token,
    // outcome は finish が書いたものだけ
    saved: state === 'succeeded' || state === 'failed' ? (outcome as OperationOutcome) : { state },
  };
}

/** トークンからの依頼の保存。認証のモジュールが持つテーブル（operation_requests）を読み書きし、依頼したトークンを読む */
export class PostgresOperationRequestRepository implements OperationRequestRepository {
  constructor(private readonly db: Db) {}

  async create(
    { input, ...request }: Parameters<OperationRequestRepository['create']>[0],
    limit: number,
  ): Promise<OperationRequest | null> {
    return this.db.transaction(async (tx) => {
      // 同じ依頼が同時に届いても 2 つ作らないよう、トークンごとに 1 件ずつ進める
      const [token] = await tx
        .select(TOKEN)
        .from(apiTokens)
        .where(eq(apiTokens.id, request.tokenId))
        .for('update');
      if (!token) throw new Error('依頼したトークンがない');
      const [waiting] = await tx
        .select()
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
      if (waiting) return toRequest({ request: waiting, token });
      const kept = await tx.$count(
        operationRequests,
        eq(operationRequests.tokenId, request.tokenId),
      );
      if (kept >= limit) return null;
      const [created] = await tx
        .insert(operationRequests)
        .values({ id: uuidV7Ids.newId(), input, ...request })
        .returning();
      if (!created) throw new Error('依頼を作れない');
      return toRequest({ request: created, token });
    });
  }

  async find(userId: string, id: string): Promise<OperationRequest | null> {
    if (!isUuid(id)) return null;
    const [row] = await this.db
      .select({ request: operationRequests, token: TOKEN })
      .from(operationRequests)
      .innerJoin(apiTokens, eq(apiTokens.id, operationRequests.tokenId))
      .where(and(eq(operationRequests.id, id), eq(operationRequests.userId, userId)));
    return row ? toRequest(row) : null;
  }

  async listWaiting(userId: string, now: Date, limit: number) {
    return this.db
      .select({
        id: operationRequests.id,
        operation: operationRequests.operation,
        token: TOKEN,
        expiresAt: operationRequests.expiresAt,
        // 入力には大きい内容も入るので、全部は読み出さない
        targetId: sql<
          string | null
        >`coalesce(${operationRequests.input} #>> '{params,id}', ${operationRequests.input} ->> 'id')`,
      })
      .from(operationRequests)
      .innerJoin(apiTokens, eq(apiTokens.id, operationRequests.tokenId))
      .where(
        and(
          eq(operationRequests.userId, userId),
          eq(operationRequests.state, 'pending'),
          gt(operationRequests.expiresAt, now),
          isNull(apiTokens.revokedAt),
        ),
      )
      .orderBy(desc(operationRequests.createdAt), desc(operationRequests.id))
      .limit(limit);
  }

  async cancel(id: string): Promise<OperationRequest | null> {
    const moved = await this.move(id, 'cancelled', ({ saved }) => saved.state === 'pending');
    return moved && moved.request;
  }

  async start(id: string, now: Date) {
    const moved = await this.move(
      id,
      'running',
      (request) => operationRequestState(request, now) === 'pending',
    );
    return moved && { started: moved.moved, request: moved.request };
  }

  /** 依頼とトークンをロックして読み、進めてよければ state を変える。返すのは、そのあとの依頼 */
  private async move(
    id: string,
    state: 'cancelled' | 'running',
    allowed: (request: OperationRequest) => boolean,
  ): Promise<{ moved: boolean; request: OperationRequest } | null> {
    if (!isUuid(id)) return null;
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ request: operationRequests, token: TOKEN })
        .from(operationRequests)
        .innerJoin(apiTokens, eq(apiTokens.id, operationRequests.tokenId))
        .where(eq(operationRequests.id, id))
        .for('update');
      if (!row) return null;
      const request = toRequest(row);
      if (!allowed(request)) return { moved: false, request };
      await tx.update(operationRequests).set({ state }).where(eq(operationRequests.id, id));
      return { moved: true, request: { ...request, saved: { state } } };
    });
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
