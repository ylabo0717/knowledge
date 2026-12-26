import {
  type Mail,
  type MailConnection,
  MailDeliveryError,
  type MailFailureReason,
  type MailSender,
  type MailSettings,
  type MailSettingsDeps,
} from '@knowledge/core';
import { createTransport } from 'nodemailer';
import { type Env, requiredFromEnv, urlFromEnv } from '../env.js';

/**
 * SMTP サーバーにつなぐまでと、つながったあとの応答を待つ時間の上限（ミリ秒）。nodemailer の既定は 2 分と 10 分で、
 * サーバーがつながったまま黙ると、ログインのコードを頼んだ人が 10 分待たされる
 */
const TIMEOUT_MS = 30_000;

/** 差出人の形。アドレスがなくても nodemailer は受け取り、送るときに SMTP サーバーが断る */
const FROM = /^(?:(?<name>[^<>]*)<(?<named>[^\s<>@]+@[^\s<>@]+)>|(?<bare>[^\s<>@]+@[^\s<>@]+))$/;

/** 接続先（環境変数で決めたもの）を、管理画面に見せる設定にする。パスワードは含めない */
function mailSettingsOf({ url, from }: MailConnection): MailSettings {
  const { protocol, hostname, port, username, searchParams } = new URL(url);
  const tls = protocol === 'smtps:';
  return {
    host: hostname,
    // URL に書かれていないときの番号は、送る側（nodemailer）の既定と同じにする
    port: port === '' ? (tls ? 465 : 587) : Number(port),
    security: tls
      ? 'tls'
      : searchParams.get('requireTLS') === 'true'
        ? 'starttls'
        : 'opportunistic',
    username: decodeURIComponent(username),
    fromAddress: from.address,
    fromName: from.name,
  };
}

/** 環境変数（SMTP_URL・MAIL_FROM）で決めた接続先と、管理画面に見せる設定。SMTP_URL がなければ null で、管理画面で決める */
export function mailServerFromEnv(env: Env): MailSettingsDeps['mailServer']['env'] {
  if (!env.SMTP_URL) return null;
  const url = urlFromEnv(env, 'SMTP_URL', ['smtp', 'smtps']);
  const from = FROM.exec(requiredFromEnv(env, 'MAIL_FROM'))?.groups;
  if (from === undefined) {
    throw new Error(
      'MAIL_FROM は knowledge@example.com か Knowledge <knowledge@example.com> の形で書いてください',
    );
  }
  const name = (from.name ?? '').trim().replace(/^"(.*)"$/, '$1');
  const connection = { url, from: { address: from.named ?? from.bare ?? '', name } };
  return { connection, settings: mailSettingsOf(connection) };
}

/** nodemailer のエラーの code ごとの、渡せなかったわけ */
const REASONS: Record<string, MailFailureReason> = {
  ECONNECTION: 'unreachable',
  EDNS: 'unreachable',
  ETIMEDOUT: 'unreachable',
  ESOCKET: 'unreachable',
  ETLS: 'encryption',
  EREQUIRETLS: 'encryption',
  EAUTH: 'auth',
  ENOAUTH: 'auth',
  EENVELOPE: 'refused',
  EMESSAGE: 'refused',
};

interface SmtpError {
  code?: string;
  response?: string;
  /** code に替わる前の、ソケットか TLS のエラーの code */
  originalCode?: string;
}

/** TLS の失敗。つながらないのと同じ ESOCKET で届くので、元の code で見分ける */
const TLS_CODE = /^(ERR_(SSL|TLS)|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_|EPROTO)/;

function deliveryError(error: unknown): MailDeliveryError {
  const { code = '', response, originalCode = '' } = error as SmtpError;
  const reason = TLS_CODE.test(originalCode) ? 'encryption' : (REASONS[code] ?? 'other');
  return new MailDeliveryError(reason, response ?? null, error);
}

/** SMTP サーバーへメールを渡す実装。本文は平文の UTF-8 で送る。接続は 1 通ごとに開いて閉じる */
export class SmtpMailSender implements MailSender {
  async send({ url, from }: MailConnection, mail: Mail): Promise<void> {
    const transport = createTransport({
      url,
      connectionTimeout: TIMEOUT_MS,
      socketTimeout: TIMEOUT_MS,
    });
    try {
      await transport.sendMail({ from, to: mail.to, subject: mail.subject, text: mail.text });
    } catch (error) {
      throw deliveryError(error);
    }
  }
}
