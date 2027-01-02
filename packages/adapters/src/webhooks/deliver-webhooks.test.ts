import {
  deliverWebhooks,
  type WebhookMessage,
  type WebhookSender,
  type WebhookSendResult,
} from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { MemoryUserRepository } from '../users/memory.js';
import { MemoryWebhookRepository } from './memory.js';

/** 送り先・変更履歴の位置・送る口をつないだ、知らせの配信の全体の振る舞い */

const start = new Date('2026-12-23T10:00:00+09:00');
const delivered: WebhookSendResult = { kind: 'delivered' };
const failed: WebhookSendResult = { kind: 'failed', reason: 'HTTP_500', code: null };

async function setup(...urls: string[]) {
  let now = start;
  let latest = 0;
  const users = new MemoryUserRepository();
  const createdBy = users.insert({ handle: 'admin', role: 'admin' });
  const webhooks = new MemoryWebhookRepository(users);
  const sent: { url: string; message: WebhookMessage }[] = [];
  /** 運用者が送信を許していない URL。テストが足す */
  const refused = new Set<string>();
  /** 送ったときの結果。テストが差し替える */
  let answer: WebhookSender['send'] = async () => delivered;
  const deps = {
    notes: { latestChangeSeq: async () => latest },
    webhooks,
    sender: {
      send: (target, message) => {
        sent.push({ url: target.url, message });
        return answer(target, message);
      },
    } satisfies WebhookSender,
    outbound: { allows: (url: string) => !refused.has(url) },
    clock: { now: () => now },
  };
  const ids = new Map<string, string>();
  for (const url of urls) {
    const id = uuidV7Ids.newId();
    ids.set(url, id);
    await webhooks.create(
      { id, url, createdBy, createdAt: start },
      { actorId: createdBy, action: 'webhook.created', targetId: id, detail: url, at: start },
    );
  }
  return {
    webhooks,
    sent,
    refused,
    idOf: (url: string) => ids.get(url) ?? '',
    /** 変更を count 件書く */
    change: (count = 1) => {
      latest += count;
    },
    /** 時計を、始めから minutes 分後にする */
    at: (minutes: number) => {
      now = new Date(start.getTime() + minutes * 60_000);
      return now;
    },
    respond: (next: WebhookSender['send']) => {
      answer = next;
    },
    /** 1 回配り、始めた送信を返す */
    round: () => deliverWebhooks(deps),
    /** 1 回配り、始めた送信がどれも終わるのを待って、結果をまとめる */
    deliver: async () => {
      const results = await Promise.all(await deliverWebhooks(deps));
      const failures = results.filter((result) => result !== null);
      return { delivered: results.length - failures.length, failed: failures };
    },
  };
}

const A = 'https://a.example.com/hooks';
const B = 'https://b.example.com/hooks';

describe('deliverWebhooks', () => {
  it('登録した送り先には、変更がなくても一度すぐ送り、届けば次の変更まで送らない', async () => {
    const s = await setup(A);
    expect(await s.deliver()).toEqual({ delivered: 1, failed: [] });
    expect(await s.deliver()).toEqual({ delivered: 0, failed: [] });
    s.change();
    expect((await s.deliver()).delivered).toBe(1);
    expect((await s.deliver()).delivered).toBe(0);
  });

  it('続けて起きた変更は 1 回にまとめ、変更があったことと送る時刻だけを知らせる', async () => {
    const s = await setup(A);
    await s.deliver();
    s.change(25);
    const at = s.at(3);
    await s.deliver();
    expect(s.sent).toHaveLength(2);
    expect(s.sent[1]).toEqual({
      url: A,
      message: { id: expect.any(String), type: 'notes.changed', at },
    });
    expect(s.sent[1]?.message.id).not.toBe(s.sent[0]?.message.id);
  });

  it('送っている間に起きた変更は、次の回に知らせる', async () => {
    const s = await setup(A);
    s.respond(async () => {
      s.change();
      return delivered;
    });
    await s.deliver();
    s.respond(async () => delivered);
    expect((await s.deliver()).delivered).toBe(1);
    expect((await s.deliver()).delivered).toBe(0);
  });

  it('届かなければ間をあけて同じ ID で送り直し、届けば失敗の回数を数え直す', async () => {
    const s = await setup(A);
    s.change();
    s.respond(async () => failed);
    expect(await s.deliver()).toEqual({
      delivered: 0,
      failed: [
        {
          id: s.idOf(A),
          origin: 'https://a.example.com',
          attempts: 1,
          reason: 'HTTP_500',
          code: null,
          nextAttemptAt: new Date(start.getTime() + 60_000),
        },
      ],
    });
    // 1 分後、そこから 2 分後に送り直す
    const failures: number[] = [];
    for (const minute of [0.5, 1, 2.9, 3, 6.9, 7]) {
      s.at(minute);
      if ((await s.deliver()).failed.length > 0) failures.push(minute);
    }
    expect(failures).toEqual([1, 3, 7]);
    expect(new Set(s.sent.map(({ message }) => message.id)).size).toBe(1);

    s.respond(async () => delivered);
    s.at(15);
    expect((await s.deliver()).delivered).toBe(1);
    s.change();
    s.respond(async () => failed);
    expect((await s.deliver()).failed).toMatchObject([
      { attempts: 1, nextAttemptAt: new Date(start.getTime() + 16 * 60_000) },
    ]);
  });

  it('次に送り直す時刻は、送り始めたときでなく失敗が分かったときから数える', async () => {
    const s = await setup(A);
    s.respond(async () => {
      s.at(0.5);
      return failed;
    });
    expect((await s.deliver()).failed).toMatchObject([
      { nextAttemptAt: new Date(start.getTime() + 1.5 * 60_000) },
    ]);
  });

  it('送り先は並べて送り、1 つが返事を待たせても失敗しても、ほかの送り先には届く', async () => {
    const s = await setup(A, B);
    let answerA: (result: WebhookSendResult) => void = () => {};
    let arrivedB: () => void = () => {};
    const sentToB = new Promise<void>((resolve) => {
      arrivedB = resolve;
    });
    s.respond(({ url }) => {
      if (url === A) return new Promise((resolve) => (answerA = resolve));
      arrivedB();
      return Promise.resolve(delivered);
    });
    const result = s.deliver();
    await sentToB;
    answerA(failed);
    expect(await result).toMatchObject({
      delivered: 1,
      failed: [{ origin: 'https://a.example.com' }],
    });
    expect((await s.webhooks.list()).map(({ url, attempts }) => [url, attempts])).toEqual(
      expect.arrayContaining([
        [A, 1],
        [B, 0],
      ]),
    );
  });

  it('返事をしない送り先があっても、次の変更をほかの送り先へ知らせる。返事が来たら、その間の変更をまとめて知らせる', async () => {
    const s = await setup(A, B);
    let answerA: (result: WebhookSendResult) => void = () => {};
    s.respond(({ url }) =>
      url === A ? new Promise((resolve) => (answerA = resolve)) : Promise.resolve(delivered),
    );
    const [slow, fast] = await s.round();
    await fast;
    for (let i = 0; i < 3; i++) {
      s.change();
      const sending = await s.round();
      expect(sending).toHaveLength(1);
      await Promise.all(sending);
    }
    expect(s.sent.map(({ url }) => url)).toEqual([A, B, B, B, B]);

    answerA(delivered);
    await slow;
    s.respond(async () => delivered);
    expect(await s.deliver()).toEqual({ delivered: 1, failed: [] });
    expect(s.sent.at(-1)).toMatchObject({
      url: A,
      message: { id: `msg_${s.idOf(A)}_3` },
    });
  });

  it('結果を記録できなければ約束が失敗し、ほかの送り先には響かない。しばらくして同じ ID で送り直す', async () => {
    const s = await setup(A, B);
    const record = s.webhooks.recordDelivered.bind(s.webhooks);
    s.webhooks.recordDelivered = async (claim, seq, at) => {
      if (claim.id === s.idOf(A)) throw new Error('DB につながらない');
      await record(claim, seq, at);
    };
    const [a, b] = await s.round();
    await expect(a).rejects.toThrow('DB につながらない');
    expect(await b).toBeNull();
    s.webhooks.recordDelivered = record;
    expect(await s.round()).toEqual([]);
    s.at(1);
    expect(await s.deliver()).toEqual({ delivered: 1, failed: [] });
    expect(s.sent.map(({ url }) => url)).toEqual([A, B, A]);
    expect(s.sent[2]?.message.id).toBe(s.sent[0]?.message.id);
  });

  it('送っている間に消された送り先は、失敗にせずに終える', async () => {
    const s = await setup(A, B);
    s.respond(async ({ url }) => {
      const audit = { actorId: null, targetId: null, detail: null, at: start };
      await s.webhooks.delete(s.idOf(url), () => ({ ...audit, action: 'webhook.deleted' }));
      return url === A ? delivered : failed;
    });
    await s.deliver();
    expect(await s.webhooks.list()).toEqual([]);
    expect(await s.deliver()).toEqual({ delivered: 0, failed: [] });
  });

  it('失敗の結果（ログに残す）には、署名の値も、受け取る側の秘密の値が入りうるパスとクエリーも含めない', async () => {
    const url = 'https://a.example.com/hooks/s3cret-path?key=s3cret-query';
    const s = await setup(url);
    s.respond(async () => failed);
    const { failed: failures } = await s.deliver();
    expect(failures).toMatchObject([{ origin: 'https://a.example.com' }]);
    expect(JSON.stringify(failures)).not.toMatch(/s3cret|whsec_/);
    expect(s.sent[0]?.url).toBe(url);
  });

  it('署名の値を読めない送り先には、署名のない知らせを送らずに SECRET_UNREADABLE の失敗にする', async () => {
    const s = await setup(A);
    const [due] = await s.webhooks.claimDue(0, start, start);
    s.webhooks.claimDue = async () => (due ? [{ ...due, secrets: null }] : []);
    expect((await s.deliver()).failed).toMatchObject([
      { reason: 'SECRET_UNREADABLE', attempts: 1 },
    ]);
    expect(s.sent).toEqual([]);
  });

  it('足したあとで運用者が許さなくなった送り先には送らずに HOST_NOT_ALLOWED の失敗にし、許し直せば送る', async () => {
    const s = await setup(A, B);
    s.refused.add(A);
    expect((await s.deliver()).failed).toMatchObject([{ reason: 'HOST_NOT_ALLOWED', attempts: 1 }]);
    expect(s.sent.map(({ url }) => url)).toEqual([B]);
    s.refused.clear();
    s.at(1);
    expect((await s.deliver()).failed).toEqual([]);
    expect(s.sent.map(({ url }) => url)).toEqual([B, A]);
  });
});
