import type { AuditLogRepository, WebhookRepository } from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { uuidV7Ids } from '../ids/uuidv7.js';

/** 共通テストに渡すもの。create はテストごとに呼び、送り先のない状態で返す */
export interface WebhookRepositoryFixture {
  repository: WebhookRepository;
  /** repository と同じところに書く監査ログ */
  auditLogs: AuditLogRepository;
  /** 送り先を登録する人の ID */
  adminId: string;
}

/**
 * Webhook の送り先の接続口に共通のテスト。
 * どの実装も、このテストを通ること。
 */
export function describeWebhookRepository(
  name: string,
  create: () => Promise<WebhookRepositoryFixture>,
) {
  describe(`WebhookRepository: ${name}`, () => {
    const at = (time: string) => new Date(`2026-12-23T${time}+09:00`);
    const createdAt = at('10:00:00.123');

    /** 送り先を足す。省いた項目は既定の値 */
    async function add(
      f: WebhookRepositoryFixture,
      over: { id?: string; url?: string; createdAt?: Date } = {},
    ) {
      const id = over.id ?? uuidV7Ids.newId();
      const url = over.url ?? 'https://search.example.com/hooks?key=1';
      const added = { id, url, createdBy: f.adminId, createdAt: over.createdAt ?? createdAt };
      return f.repository.create(added, {
        actorId: f.adminId,
        action: 'webhook.created',
        targetId: id,
        detail: '登録',
        at: added.createdAt,
      });
    }
    /** now に送る送り先。送っている途中の印を now で切れるように付けるので、now を戻さずに呼ぶかぎり、次の呼び出しを妨げない */
    const dueAt = (f: WebhookRepositoryFixture, seq: number, now: Date) =>
      f.repository.claimDue(seq, now, now);
    const dueIds = async (f: WebhookRepositoryFixture, seq: number, now: Date) =>
      (await dueAt(f, seq, now)).map(({ id }) => id);
    /** 届いたことを記録する。送っている途中の送り先は、取ったときに渡されたもので記録する */
    const deliver = (f: WebhookRepositoryFixture, id: string, seq: number, now: Date) =>
      f.repository.recordDelivered({ id, claimedUntil: now }, seq, now);
    /** now に送って失敗する */
    const fail = async (
      f: WebhookRepositoryFixture,
      id: string,
      seq: number,
      now: Date,
      result: ReturnType<typeof failure>,
    ) => {
      expect(await dueIds(f, seq, now)).toContain(id);
      await f.repository.recordFailed({ id, claimedUntil: now }, seq, result);
    };
    const failure = (attempts: number, nextAttemptAt: Date) =>
      ({ attempts, reason: 'HTTP_500', nextAttemptAt }) as const;

    it('足した送り先を、足したときの状態で返し、一覧にも同じものが並ぶ。監査ログも書く', async () => {
      const f = await create();
      const id = uuidV7Ids.newId();
      const { webhook } = await add(f, { id });
      expect(webhook).toEqual({
        id,
        url: 'https://search.example.com/hooks?key=1',
        createdAt,
        lastDeliveredAt: null,
        attempts: 0,
        lastError: null,
        nextAttemptAt: null,
      });
      expect(await f.repository.list()).toEqual([webhook]);
      const [log] = await f.auditLogs.list(null, 1);
      expect(log).toMatchObject({ action: 'webhook.created', targetId: id, detail: '登録' });
      expect(log?.actor?.id).toBe(f.adminId);
    });

    it('秘密の値は whsec_ のあとに 32 バイトの乱数の Base64 で、足すたびに違う。送るときに同じ値を渡し、一覧には出さない', async () => {
      const f = await create();
      const [first, second] = [await add(f), await add(f)];
      for (const { secret } of [first, second]) {
        expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
      }
      expect(first.secret).not.toBe(second.secret);
      const due = await dueAt(f, 0, createdAt);
      expect(due).toHaveLength(2);
      expect(due).toContainEqual({
        id: first.webhook.id,
        url: first.webhook.url,
        secrets: [first.secret],
        attempts: 0,
        claimedUntil: createdAt,
      });
      expect(JSON.stringify(await f.repository.list())).not.toContain('whsec_');
    });

    it('秘密の値を交換すると新しい値だけを返し、決めた時刻までは、送るときに前の値も新しい順に渡す。監査ログも書く', async () => {
      const f = await create();
      const { webhook, secret: first } = await add(f);
      const other = await add(f);
      const rotate = (now: Date, previousUntil: Date) =>
        f.repository.rotateSecret(webhook.id, { now, previousUntil }, (url) => ({
          actorId: f.adminId,
          action: 'webhook.secret_rotated',
          targetId: webhook.id,
          detail: `交換した ${url}`,
          at: now,
        }));
      const second = await rotate(at('10:10:00'), at('11:10:00'));
      expect(second?.webhook).toEqual(webhook);
      expect(second?.secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
      expect(second?.secret).not.toBe(first);
      // 応答が届かずにもう一度交換しても、受け取る側に入っている最初の値を捨てない
      const third = await rotate(at('10:20:00'), at('11:20:00'));
      // 受け取る側にどの値が入っていても間に合うよう、返す期限は、残っている前の値のうちいちばん早いもの
      expect(second?.previousUntil).toEqual(at('11:10:00'));
      expect(third?.previousUntil).toEqual(at('11:10:00'));
      const secretsAt = async (now: Date) =>
        (await dueAt(f, 0, now)).find(({ id }) => id === webhook.id)?.secrets;
      expect(await secretsAt(at('11:09:59'))).toEqual([third?.secret, second?.secret, first]);
      expect(await secretsAt(at('11:10:00'))).toEqual([third?.secret, second?.secret]);
      expect(await secretsAt(at('11:20:00'))).toEqual([third?.secret]);
      const fourth = await rotate(at('11:15:00'), at('12:15:00'));
      expect(fourth?.previousUntil).toEqual(at('11:20:00'));
      const due = await dueAt(f, 0, at('11:20:00'));
      expect(due.find(({ id }) => id === other.webhook.id)?.secrets).toEqual([other.secret]);
      const [log] = await f.auditLogs.list(null, 1);
      expect(log).toMatchObject({
        action: 'webhook.secret_rotated',
        targetId: webhook.id,
        detail: `交換した ${webhook.url}`,
      });
      expect(JSON.stringify(await f.repository.list())).not.toContain('whsec_');
    });

    it('一覧は、作った日時の新しい順（同じなら ID の大きい順）', async () => {
      const f = await create();
      const oldest = (await add(f, { createdAt: at('09:00:00') })).webhook.id;
      const tied = [(await add(f)).webhook.id, (await add(f)).webhook.id].sort().reverse();
      const newest = (await add(f, { createdAt: at('11:00:00') })).webhook.id;
      expect((await f.repository.list()).map(({ id }) => id)).toEqual([newest, ...tied, oldest]);
    });

    it('まだ一度も届いていない送り先には、変更がなくても送る。届いたら、そのあとの変更があるまで送らない', async () => {
      const f = await create();
      const { id } = (await add(f)).webhook;
      expect(await dueIds(f, 0, createdAt)).toEqual([id]);
      await deliver(f, id, 0, at('10:00:01'));
      expect(await dueIds(f, 0, at('10:00:02'))).toEqual([]);
      expect(await dueIds(f, 3, at('10:00:02'))).toEqual([id]);
      await deliver(f, id, 3, at('10:00:03'));
      expect(await dueIds(f, 3, at('23:00:00'))).toEqual([]);
      expect((await f.repository.list())[0]?.lastDeliveredAt).toEqual(at('10:00:03'));
    });

    it('失敗を記録すると、次に送る時刻までは送らない。届けば失敗の記録が消える', async () => {
      const f = await create();
      const { id } = (await add(f)).webhook;
      await fail(f, id, 5, createdAt, failure(2, at('10:02:00')));
      expect((await f.repository.list())[0]).toMatchObject({
        lastDeliveredAt: null,
        attempts: 2,
        lastError: 'HTTP_500',
        nextAttemptAt: at('10:02:00'),
      });
      // 待っている間に変更が増えても、早めない
      expect(await dueIds(f, 9, at('10:01:59.999'))).toEqual([]);
      expect((await dueAt(f, 9, at('10:02:00')))[0]).toMatchObject({ id, attempts: 2 });

      await deliver(f, id, 9, at('10:02:01'));
      expect((await f.repository.list())[0]).toMatchObject({
        lastDeliveredAt: at('10:02:01'),
        attempts: 0,
        lastError: null,
        nextAttemptAt: null,
      });
    });

    it('遅れて終わった送信は、もっと先まで知らせた位置を戻さず、知らせ終えた分の失敗も残さない', async () => {
      const f = await create();
      const { id } = (await add(f)).webhook;
      await deliver(f, id, 8, at('10:00:05'));
      await deliver(f, id, 5, at('10:00:06'));
      expect(await dueIds(f, 8, at('10:00:07'))).toEqual([]);

      const [late] = await f.repository.claimDue(9, at('10:01:00'), at('10:01:30'));
      const [next] = await f.repository.claimDue(9, at('10:01:30'), at('10:02:00'));
      if (!late || !next) throw new Error('取れなかった');
      await f.repository.recordDelivered(late, 9, at('10:01:31'));
      await f.repository.recordFailed(next, 9, failure(1, at('10:03:00')));
      expect((await f.repository.list())[0]).toMatchObject({ attempts: 0, nextAttemptAt: null });
      // 送信は終わったので、次の変更は期限を待たずに知らせる
      expect(await dueIds(f, 10, at('10:01:32'))).toEqual([id]);
    });

    it('期限が切れてほかの送信が取ったあとに、前の送信が終わっても、あとの送信は途中のままで、失敗も上書きしない', async () => {
      const f = await create();
      const { id } = (await add(f)).webhook;
      const [late] = await f.repository.claimDue(5, at('10:00:00'), at('10:00:30'));
      const [next] = await f.repository.claimDue(6, at('10:00:30'), at('10:01:00'));
      if (!late || !next) throw new Error('取れなかった');
      await f.repository.recordFailed(late, 5, failure(1, at('10:05:00')));
      expect((await f.repository.list())[0]).toMatchObject({ attempts: 0, nextAttemptAt: null });
      await f.repository.recordDelivered(late, 5, at('10:00:31'));
      expect((await f.repository.list())[0]?.lastDeliveredAt).toEqual(at('10:00:31'));
      expect(await dueIds(f, 6, at('10:00:40'))).toEqual([]);
      await f.repository.recordFailed(next, 6, failure(1, at('10:00:50')));
      expect(await dueIds(f, 6, at('10:00:50'))).toEqual([id]);
    });

    it('再送を待っている送り先だけを、すぐ送るようにできる。失敗の回数は変えない', async () => {
      const f = await create();
      const waiting = (await add(f)).webhook.id;
      const fine = (await add(f)).webhook.id;
      await fail(f, waiting, 1, createdAt, failure(7, at('11:00:00')));
      await deliver(f, fine, 1, at('10:00:01'));
      const before = await f.repository.list();

      expect(await f.repository.retry(waiting, at('10:10:00'))).toBe(true);
      expect(await f.repository.retry(fine, at('10:10:00'))).toBe(true);
      expect(await dueIds(f, 1, at('10:10:00'))).toEqual([waiting]);
      expect(await f.repository.list()).toEqual(
        before.map((webhook) =>
          webhook.id === waiting ? { ...webhook, nextAttemptAt: at('10:10:00') } : webhook,
        ),
      );
      // もう送る時刻が来ていれば、時刻を後ろへずらさない
      expect(await f.repository.retry(waiting, at('10:20:00'))).toBe(true);
      expect(await dueIds(f, 1, at('10:10:00'))).toEqual([waiting]);
    });

    it('送っている途中の送り先は、結果を記録するか期限が来るまで渡さない。ほかの送り先は渡す', async () => {
      const f = await create();
      const slow = (await add(f)).webhook.id;
      /** seq までを知らせる送り先を、30 秒の期限で取る */
      const claim = (seq: number, now: Date) =>
        f.repository.claimDue(seq, now, new Date(now.getTime() + 30_000));
      const [first] = await claim(1, at('10:00:00'));
      expect(first).toMatchObject({ id: slow, claimedUntil: at('10:00:30') });
      const fast = (await add(f)).webhook.id;
      // 送っている間に変更が増えても、送っている途中の送り先には送らない
      const second = await claim(2, at('10:00:01'));
      expect(second).toMatchObject([{ id: fast }]);
      if (!first || !second[0]) throw new Error('取れなかった');
      await f.repository.recordDelivered(second[0], 2, at('10:00:02'));
      expect(await claim(3, at('10:00:03'))).toMatchObject([{ id: fast }]);

      await f.repository.recordDelivered(first, 1, at('10:00:08'));
      const [third] = await claim(3, at('10:00:09'));
      expect(third).toMatchObject({ id: slow });
      if (!third) throw new Error('取れなかった');
      await f.repository.recordFailed(third, 3, failure(1, at('10:00:20')));
      expect(await claim(3, at('10:00:20'))).toMatchObject([{ id: slow }]);
      // 結果を記録しないまま落ちた送信は、期限が来たら送り直す
      expect(await claim(3, at('10:00:32.999'))).toEqual([]);
      expect(await claim(3, at('10:00:33'))).toMatchObject([{ id: fast }]);
      expect(await claim(3, at('10:00:50'))).toMatchObject([{ id: slow }]);
    });

    it('同時に取っても、1 つの送り先を受け取るのは 1 つだけ', async () => {
      const f = await create();
      const ids = [];
      for (let i = 0; i < 5; i++) ids.push((await add(f)).webhook.id);
      const claimed = await Promise.all(
        Array.from({ length: 4 }, () => f.repository.claimDue(1, at('10:00:00'), at('10:00:30'))),
      );
      expect(claimed.flatMap((rows) => rows.map(({ id }) => id)).sort()).toEqual(ids.sort());
    });

    it('消した送り先は一覧と送る相手から消え、消したことを 1 回だけ、消した URL から作った監査ログに残す', async () => {
      const f = await create();
      const gone = (await add(f, { url: 'https://gone.example.com/a' })).webhook.id;
      const kept = (await add(f)).webhook.id;
      const deletedAt = at('10:30:00');
      const audit = (url: string) => ({
        actorId: f.adminId,
        action: 'webhook.deleted' as const,
        targetId: gone,
        detail: `消した ${url}`,
        at: deletedAt,
      });
      await f.repository.delete(gone, audit);
      await f.repository.delete(gone, audit);
      expect((await f.repository.list()).map(({ id }) => id)).toEqual([kept]);
      expect(await dueIds(f, 1, deletedAt)).toEqual([kept]);
      const logs = await f.auditLogs.list(null, 10);
      expect(logs.filter(({ targetId }) => targetId === gone)).toMatchObject([
        { action: 'webhook.deleted', detail: '消した https://gone.example.com/a', at: deletedAt },
        { action: 'webhook.created' },
      ]);
    });

    it('ない送り先と形の正しくない ID への操作は、失敗せずに何もしない', async () => {
      const f = await create();
      const { webhook } = await add(f);
      for (const id of [uuidV7Ids.newId(), 'not-a-uuid']) {
        expect(await f.repository.retry(id, createdAt)).toBe(false);
        await deliver(f, id, 1, createdAt);
        const claim = { id, claimedUntil: createdAt };
        await f.repository.recordFailed(claim, 1, failure(1, createdAt));
        const noAudit = () => {
          throw new Error('何も変えていないのに監査ログを作った');
        };
        await f.repository.delete(id, noAudit);
        const times = { now: createdAt, previousUntil: createdAt };
        expect(await f.repository.rotateSecret(id, times, noAudit)).toBeNull();
      }
      expect(await f.repository.list()).toEqual([webhook]);
    });
  });
}
