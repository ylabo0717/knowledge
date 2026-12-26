import type { Mail, Mailer } from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/** 共通テストに渡すもの */
export interface MailerFixture {
  mailer: Mailer;
  /** 相手のサーバーが受け取ったメール。届いた順。to は SMTP の封筒の宛先（複数ならカンマでつなぐ） */
  received(): Promise<Mail[]>;
  /** 相手のサーバーが受け取らない宛先 */
  refusedAddress: string;
}

/**
 * メールを送る口（Mailer）に共通のテスト。接続先を渡して送る口（MailSender）も、接続先を決めて Mailer にして通す。
 * どの実装も、このテストを通ること。create はテストごとに呼ぶ。
 */
export function describeMailer(name: string, create: () => Promise<MailerFixture>) {
  describe(`Mailer: ${name}`, () => {
    it('宛先・件名・本文がそのまま届く', async () => {
      const f = await create();
      const mail = {
        to: 'alice@example.com',
        subject: '佐藤 ボブさんが「デプロイの手順」にコメントしました',
        text: '手順の 3 番目は古くなっています。\n\nhttps://knowledge.example.com/notes/1\n',
      };
      await f.mailer.send(mail);
      expect(await f.received()).toEqual([mail]);
    });

    it('件名に改行があっても、続きは件名のままで、ヘッダーや宛先にならない', async () => {
      const f = await create();
      await f.mailer.send({
        to: 'alice@example.com',
        subject: 'こんにちは\r\nBcc: mallory@example.com',
        text: '本文',
      });
      const received = await f.received();
      expect(received.map((m) => m.to)).toEqual(['alice@example.com']);
      expect(received[0]?.subject).toContain('Bcc: mallory@example.com');
    });

    it('相手のサーバーが受け取らなければ投げ、届かない', async () => {
      const f = await create();
      await expect(
        f.mailer.send({ to: f.refusedAddress, subject: '件名', text: '本文' }),
      ).rejects.toThrow();
      expect(await f.received()).toEqual([]);
    });
  });
}
