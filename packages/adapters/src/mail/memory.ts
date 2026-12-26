import {
  type Mail,
  type MailConnection,
  MailDeliveryError,
  type Mailer,
  type MailSender,
} from '@knowledge/core';
import { AesSecretCipher } from '../cipher/aes.js';

/** テストと開発用の、送ったメールをメモリに貯める実装 */
export class MemoryMailer implements Mailer {
  readonly sent: Mail[] = [];
  private readonly refused = new Set<string>();

  /** この宛先へのメールを、相手のサーバーが受け取らなかったものとして投げる */
  refuse(address: string): void {
    this.refused.add(address);
  }

  async send(mail: Mail): Promise<void> {
    if (this.refused.has(mail.to)) throw new Error(`宛先 ${mail.to} は受け取られなかった`);
    this.sent.push({ ...mail });
  }
}

/** テスト用の、渡したメールを接続先ごとメモリに貯める実装 */
export class MemoryMailSender implements MailSender {
  readonly sent: { connection: MailConnection; mail: Mail }[] = [];
  /** 次から渡せなかったことにするわけ。null なら渡せる */
  failure: ConstructorParameters<typeof MailDeliveryError> | null = null;
  private readonly refused = new Set<string>();

  /** この宛先へのメールを、相手のサーバーが受け取らなかったものとして投げる */
  refuse(address: string): void {
    this.refused.add(address);
  }

  async send(connection: MailConnection, mail: Mail): Promise<void> {
    if (this.failure !== null) throw new MailDeliveryError(...this.failure);
    if (this.refused.has(mail.to)) throw new MailDeliveryError('refused', null, null);
    this.sent.push({ connection, mail });
  }
}

/** テスト用の、環境変数で決めていないメールのサーバー */
export const memoryMailServer = () => ({
  env: null,
  sender: new MemoryMailSender(),
  cipher: new AesSecretCipher(Buffer.alloc(32)),
});
