import { Socket } from 'node:net';
import {
  type Mail,
  type MailConnection,
  type MailSender,
  type MailSettings,
  mailConnectionOf,
} from '@knowledge/core';
import { simpleParser } from 'mailparser';
import { SMTPServer } from 'smtp-server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeMailer } from './contract.js';
import { MemoryMailer, MemoryMailSender } from './memory.js';
import { SmtpMailSender } from './smtp.js';

const REFUSED = 'nobody@example.com';

describeMailer('memory', async () => {
  const mailer = new MemoryMailer();
  mailer.refuse(REFUSED);
  return { mailer, received: async () => mailer.sent, refusedAddress: REFUSED };
});

describeMailer('memory（接続先を渡すもの）', async () => {
  const sender = new MemoryMailSender();
  sender.refuse(REFUSED);
  return {
    mailer: mailerTo({ url: 'smtp://localhost', from: { address: '', name: '' } }, sender),
    received: async () => sender.sent.map(({ mail }) => mail),
    refusedAddress: REFUSED,
  };
});

const servers: SMTPServer[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
});

/** server を空いているポートで待たせ、ポートの番号を返す。テストが終わると閉じる */
function listen(server: SMTPServer): Promise<number> {
  servers.push(server);
  // 送る側が途中で切ると、サーバーが error を出す。受け取らないとテストが止まる
  server.on('error', () => {});
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.server.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
}

/** 接続先を決めたメールの口 */
const mailerTo = (connection: MailConnection, sender: MailSender = new SmtpMailSender()) => ({
  send: (mail: Mail) => sender.send(connection, mail),
});

// 同じプロセスの中に立てた SMTP サーバーへ、実際に SMTP で送る
describeMailer('smtp', async () => {
  const received: Mail[] = [];
  const server = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS'],
    logger: false,
    onRcptTo(address, _session, callback) {
      if (address.address === REFUSED) return callback(new Error('宛先が存在しない'));
      callback();
    },
    onData(stream, session, callback) {
      simpleParser(stream).then((parsed) => {
        received.push({
          to: session.envelope.rcptTo.map((r) => r.address).join(','),
          subject: parsed.subject ?? '',
          text: parsed.text ?? '',
        });
        callback();
      }, callback);
    },
  });
  const port = await listen(server);
  const mailer = mailerTo({
    url: `smtp://127.0.0.1:${port}`,
    from: { address: 'knowledge@example.com', name: 'Knowledge' },
  });
  return { mailer, received: async () => received, refusedAddress: REFUSED };
});

it('サーバーが本文を受け取ったまま応答しなければ、30 秒黙ったところで失敗にする', async () => {
  /** ソケットごとの、黙ったままでいられる時間の上限 */
  const limits = new Map<Socket, number>();
  const setTimeout = Socket.prototype.setTimeout;
  vi.spyOn(Socket.prototype, 'setTimeout').mockImplementation(function (this: Socket, ms, done) {
    limits.set(this, ms);
    return setTimeout.call(this, ms, done);
  });
  let limit: number | undefined;
  const port = await listen(
    new SMTPServer({
      authOptional: true,
      disabledCommands: ['STARTTLS'],
      logger: false,
      // 本文を読み終えても callback を呼ばずに黙る。待つ代わりに、送る側の上限の時間が過ぎたことにする
      onData: (stream) =>
        stream.resume().on('end', () => {
          const client = [...limits.keys()].find((socket) => socket.remotePort === port);
          limit = client && limits.get(client);
          client?.emit('timeout');
        }),
    }),
  );
  const mailer = mailerTo({
    url: `smtp://127.0.0.1:${port}`,
    from: { address: 'knowledge@example.com', name: '' },
  });
  await expect(
    mailer.send({ to: 'alice@example.com', subject: '件名', text: '本文' }),
  ).rejects.toMatchObject({ reason: 'unreachable', cause: { code: 'ETIMEDOUT' } });
  expect(limit).toBe(30_000);
});

describe('管理画面で決めた接続先', () => {
  const settings: MailSettings = {
    host: '127.0.0.1',
    port: 0,
    security: 'opportunistic',
    username: 'us/er@example.com',
    fromAddress: 'knowledge@example.com',
    fromName: '社内, "ナレッジ"',
  };
  const password = 'p@ss:/?#%40 語';
  const mail = { to: 'alice@example.com', subject: '件名', text: '本文' };
  /** 認証を求め、届いた差出人のヘッダーを残すサーバー */
  const start = async (options: ConstructorParameters<typeof SMTPServer>[0] = {}) => {
    const from: unknown[] = [];
    const port = await listen(
      new SMTPServer({
        disabledCommands: ['STARTTLS'],
        allowInsecureAuth: true,
        logger: false,
        onAuth: (auth, _session, callback) =>
          auth.username === settings.username && auth.password === password
            ? callback(null, { user: 'u' })
            : callback(Object.assign(new Error('だめ'), { responseCode: 535 })),
        onData: (stream, _session, callback) => {
          simpleParser(stream).then((parsed) => {
            from.push(parsed.from?.value[0]);
            callback();
          }, callback);
        },
        ...options,
      }),
    );
    return { port, from };
  };

  it('記号を含むユーザー名・パスワード・差出人の名前を、そのまま使う', async () => {
    const { port, from } = await start();
    await mailerTo(mailConnectionOf({ ...settings, port }, password)).send(mail);
    expect(from).toEqual([
      expect.objectContaining({ address: 'knowledge@example.com', name: '社内, "ナレッジ"' }),
    ]);
  });

  it('渡せなかったわけを見分ける', async () => {
    const reasonOf = (changes: Partial<MailSettings>, pass = password) =>
      mailerTo(mailConnectionOf({ ...settings, ...changes }, pass))
        .send(mail)
        .then(
          () => null,
          (error) => [error.reason, error.response?.slice(0, 3) ?? null],
        );
    const { port } = await start();
    expect(await reasonOf({ port }, 'wrong')).toEqual(['auth', '535']);
    // 暗号化に切り替えられないサーバー
    expect((await reasonOf({ port, security: 'starttls' }))?.[0]).toBe('encryption');
    expect((await reasonOf({ port, security: 'tls' }))?.[0]).toBe('encryption');
    // 自己署名の証明書（smtp-server の既定）
    const selfSigned = await start({ secure: true });
    expect(await reasonOf({ port: selfSigned.port, security: 'tls' })).toEqual([
      'encryption',
      null,
    ]);
    const refusing = await start({
      onMailFrom: (_address, _session, callback) => callback(new Error('だめ')),
    });
    expect(await reasonOf({ port: refusing.port })).toEqual(['refused', '550']);
    // 閉じたポート
    const closed = await start();
    await new Promise<void>((done) => servers.pop()?.close(() => done()));
    expect(await reasonOf({ port: closed.port })).toEqual(['unreachable', null]);
  });
});
