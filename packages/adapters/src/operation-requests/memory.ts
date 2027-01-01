import { isDeepStrictEqual } from 'node:util';
import {
  type OperationOutcome,
  type OperationRequest,
  type OperationRequestRepository,
  operationRequestState,
} from '@knowledge/core';
import { uuidV7Ids } from '../ids/uuidv7.js';
import type { MemoryApiTokenRepository } from '../tokens/memory.js';

/** 入力にある対象の ID。操作によって、params の中か、じかに入る */
function targetOf(input: unknown): string | null {
  const { params, id } = input as { params?: { id?: string }; id?: string };
  return params?.id ?? id ?? null;
}

type Row = Omit<OperationRequest, 'token'> & { tokenId: string };

/** メモリーに持つ依頼。テストや手元の試行で使う */
export class MemoryOperationRequestRepository implements OperationRequestRepository {
  private readonly rows = new Map<string, Row>();

  constructor(private readonly tokens: Pick<MemoryApiTokenRepository, 'summaryOf'>) {}

  async create(
    request: Parameters<OperationRequestRepository['create']>[0],
    limit: number,
  ): Promise<OperationRequest | null> {
    // DB の JSON の列に入れて読んだのと同じ値にする
    const input = JSON.parse(JSON.stringify(request.input));
    const waiting = [...this.rows.values()].find(
      (row) =>
        row.tokenId === request.tokenId &&
        row.operation === request.operation &&
        isDeepStrictEqual(row.input, input) &&
        row.saved.state === 'pending' &&
        row.expiresAt > request.createdAt,
    );
    const kept = [...this.rows.values()].filter(({ tokenId }) => tokenId === request.tokenId);
    if (!waiting && kept.length >= limit) return null;
    const row = waiting ?? {
      ...request,
      input,
      id: uuidV7Ids.newId(),
      saved: { state: 'pending' as const },
    };
    this.rows.set(row.id, row);
    return this.toRequest(row);
  }

  async find(userId: string, id: string): Promise<OperationRequest | null> {
    const row = this.byId(id);
    return row?.userId === userId ? this.toRequest(row) : null;
  }

  async listWaiting(userId: string, now: Date, limit: number) {
    return [...this.rows.values()]
      .filter((row) => row.userId === userId)
      .map((row) => this.toRequest(row))
      .filter((request) => operationRequestState(request, now) === 'pending')
      .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
      .slice(0, limit)
      .map(({ id, operation, token, expiresAt, input }) => ({
        id,
        operation,
        token,
        expiresAt,
        targetId: targetOf(input),
      }));
  }

  async cancel(id: string): Promise<OperationRequest | null> {
    const row = this.byId(id);
    if (!row) return null;
    if (row.saved.state === 'pending') row.saved = { state: 'cancelled' };
    return this.toRequest(row);
  }

  async start(id: string, now: Date) {
    const row = this.byId(id);
    if (!row) return null;
    const started = operationRequestState(this.toRequest(row), now) === 'pending';
    if (started) row.saved = { state: 'running' };
    return { started, request: this.toRequest(row) };
  }

  async finish(id: string, outcome: OperationOutcome): Promise<void> {
    const row = this.byId(id);
    if (row?.saved.state === 'running') {
      row.saved = JSON.parse(JSON.stringify(outcome));
    }
  }

  async deleteCreatedBefore(before: Date): Promise<number> {
    const old = [...this.rows.values()].filter(({ createdAt }) => createdAt <= before);
    for (const { id } of old) this.rows.delete(id);
    return old.length;
  }

  private byId(id: string) {
    return this.rows.get(id.toLowerCase());
  }

  private toRequest({ tokenId, ...row }: Row): OperationRequest {
    return { ...row, token: { id: tokenId, ...this.tokens.summaryOf(tokenId) } };
  }
}
