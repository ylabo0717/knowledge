import type { OperationRequestRepository } from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/** 共通テストに渡すもの */
export interface OperationRequestRepositoryFixture {
  repository: OperationRequestRepository;
  /** 名前が CI のトークンと、その持ち主を書く */
  insertToken(): Promise<{ userId: string; tokenId: string }>;
  /** トークンを失効させる */
  revoke(token: { userId: string; tokenId: string }): Promise<void>;
}

const createdAt = new Date('2026-12-31T10:00:00.123+09:00');
const expiresAt = new Date('2026-12-31T10:30:00.123+09:00');
const soon = new Date('2026-12-31T10:01:00+09:00');
/** 数の上限を確かめないテストで渡す */
const PLENTY = 100;
const input = { params: { id: 'n-1' }, body: { b: 1, a: ['x', null] } };

/** トークンからの依頼の保存の接続口に共通のテスト。create はテストごとに呼ぶ */
export function describeOperationRequestRepository(
  name: string,
  create: () => Promise<OperationRequestRepositoryFixture>,
) {
  describe(`OperationRequestRepository: ${name}`, () => {
    const setup = async () => {
      const fixture = await create();
      const token = await fixture.insertToken();
      const asked = {
        ...token,
        operation: 'notes.purge',
        input: input as unknown,
        createdAt,
        expiresAt,
      };
      const make = async (request: typeof asked) => {
        const created = await fixture.repository.create(request, PLENTY);
        if (created === null) throw new Error('依頼を作れない');
        return created;
      };
      return { ...fixture, token, asked, make, request: await make(asked) };
    };

    it('作った依頼を、依頼したトークンの名前と一緒に、本人だけに返す', async () => {
      const { repository, token, request, insertToken } = await setup();
      expect(request).toEqual({
        id: expect.any(String),
        userId: token.userId,
        token: { id: token.tokenId, name: 'CI', revokedAt: null },
        operation: 'notes.purge',
        input,
        createdAt,
        expiresAt,
        saved: { state: 'pending' },
      });
      expect(await repository.find(token.userId, request.id)).toEqual(request);
      expect(await repository.find((await insertToken()).userId, request.id)).toBeNull();
      expect(await repository.find(token.userId, 'x')).toBeNull();
    });

    it('同じ依頼を同時に送り直しても 1 つで、違う依頼・違うトークン・終わったあとは別にする', async () => {
      const { repository, asked, make, request, insertToken } = await setup();
      // キーの順が違っても同じ入力
      const again = { ...asked, input: { body: { a: ['x', null], b: 1 }, params: { id: 'n-1' } } };
      const same = await Promise.all([make(again), make(again)]);
      expect(same.map(({ id }) => id)).toEqual([request.id, request.id]);
      const fresh = [
        { ...asked, operation: 'notes.takeOver' },
        { ...asked, input: { params: { id: 'n-2' } } },
        { ...asked, ...(await insertToken()) },
        { ...asked, createdAt: expiresAt, expiresAt: new Date('2026-12-31T11:00:00+09:00') },
      ];
      for (const other of fresh) {
        expect((await make(other)).id).not.toBe(request.id);
      }
      await repository.cancel(request.id);
      expect((await make(asked)).id).not.toBe(request.id);
    });

    it('トークンごとに、終わったものも含めて limit 件までしか残さない。待っている同じ依頼は返す', async () => {
      const { repository, asked, make, request, insertToken } = await setup();
      const second = { ...asked, operation: 'notes.takeOver' };
      const third = { ...asked, operation: 'me.tokens.list' };
      await repository.cancel((await make(second)).id);
      expect(await repository.create(third, 2)).toBeNull();
      expect((await repository.create(asked, 2))?.id).toBe(request.id);
      expect(await repository.create({ ...third, ...(await insertToken()) }, 2)).not.toBeNull();
      expect(await repository.create(third, 3)).not.toBeNull();
    });

    it('同時に始めても 1 回だけで、結果を書ける。終わったものは取り消せない', async () => {
      const { repository, token, request } = await setup();
      const started = await Promise.all([1, 2, 3].map(() => repository.start(request.id, soon)));
      expect(started.map((one) => one?.started).toSorted()).toEqual([false, false, true]);
      // どれも、始まったあとの依頼を返す
      const running = { ...request, saved: { state: 'running' } };
      expect(started.map((one) => one?.request)).toEqual([running, running, running]);
      expect((await repository.find(token.userId, request.id))?.saved).toEqual({
        state: 'running',
      });
      expect(await repository.cancel(request.id)).toEqual(running);
      await repository.finish(request.id, { state: 'succeeded', result: null });
      const saved = { state: 'succeeded', result: null };
      expect((await repository.find(token.userId, request.id))?.saved).toEqual(saved);
      await repository.finish(request.id, { state: 'failed', error: { code: 'X', message: '' } });
      expect((await repository.find(token.userId, request.id))?.saved).toEqual(saved);
      expect(await repository.start(request.id, soon)).toEqual({
        started: false,
        request: { ...request, saved },
      });
    });

    it('できなかった理由を残す', async () => {
      const { repository, token, request } = await setup();
      const outcome = {
        state: 'failed' as const,
        error: { code: 'CONFLICT', message: '変わった', data: { current: { version: 2 } } },
      };
      await repository.finish(request.id, outcome);
      expect((await repository.find(token.userId, request.id))?.saved).toEqual({
        state: 'pending',
      });
      await repository.start(request.id, soon);
      await repository.finish(request.id, outcome);
      expect((await repository.find(token.userId, request.id))?.saved).toEqual(outcome);
    });

    it('取り消したもの、期限ちょうどのもの、トークンが失効したものは始められない', async () => {
      const cancelled = await setup();
      const after = { ...cancelled.request, saved: { state: 'cancelled' } };
      expect(await cancelled.repository.cancel(cancelled.request.id)).toEqual(after);
      expect(await cancelled.repository.start(cancelled.request.id, soon)).toEqual({
        started: false,
        request: after,
      });
      const expired = await setup();
      expect(await expired.repository.start(expired.request.id, expiresAt)).toEqual({
        started: false,
        request: expired.request,
      });
      const revoked = await setup();
      await revoked.revoke(revoked.token);
      expect(await revoked.repository.start(revoked.request.id, soon)).toEqual({
        started: false,
        request: {
          ...revoked.request,
          token: { ...revoked.request.token, revokedAt: expect.any(Date) },
        },
      });
    });

    it('待っている依頼を、本人の分だけ新しい順に並べる。始めたもの、終わったもの、期限ちょうどのもの、トークンが失効したものは並べない', async () => {
      const { repository, asked, make, token, request, insertToken, revoke } = await setup();
      const newer = await make({ ...asked, input: { id: 'n-3' }, createdAt: soon });
      const waiting = (
        { id, operation, token, expiresAt }: typeof newer,
        targetId: string | null = null,
      ) => ({ id, operation, token, expiresAt, targetId });
      const list = (at = soon, limit = PLENTY) => repository.listWaiting(token.userId, at, limit);
      // 対象の ID は、params の中にもじかにも入る
      expect(await list()).toEqual([waiting(newer, 'n-3'), waiting(request, 'n-1')]);
      expect(await list(soon, 1)).toEqual([waiting(newer, 'n-3')]);
      expect(await list(expiresAt)).toEqual([]);
      expect(await repository.listWaiting((await insertToken()).userId, soon, PLENTY)).toEqual([]);
      await repository.start(newer.id, soon);
      expect(await list()).toEqual([waiting(request, 'n-1')]);
      const cancelled = await make({ ...asked, operation: 'notes.takeOver' });
      await repository.cancel(cancelled.id);
      expect(await list()).toEqual([waiting(request, 'n-1')]);
      const noTarget = await make({ ...asked, operation: 'me.exportZip', input: {} });
      expect(await list()).toContainEqual(waiting(noTarget));
      await revoke(token);
      expect(await list()).toEqual([]);
    });

    it('ない依頼は、取り消すことも始めることもできない', async () => {
      const { repository, request } = await setup();
      await repository.deleteCreatedBefore(createdAt);
      for (const id of [request.id, 'x']) {
        expect(await repository.cancel(id)).toBeNull();
        expect(await repository.start(id, soon)).toBeNull();
      }
    });

    it('古い依頼だけを消す', async () => {
      const { repository, asked, make, token, request } = await setup();
      const later = await make({ ...asked, operation: 'x', createdAt: soon });
      expect(await repository.deleteCreatedBefore(createdAt)).toBeGreaterThanOrEqual(1);
      expect(await repository.find(token.userId, request.id)).toBeNull();
      expect(await repository.find(token.userId, later.id)).toEqual(later);
    });
  });
}
