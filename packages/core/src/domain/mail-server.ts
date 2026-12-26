/**
 * メールを渡す SMTP サーバーの設定。
 */

/**
 * 通信の暗号化。
 * - tls: つないだ初めから暗号化する（ポート 465 が多い）
 * - starttls: つないだあと必ず暗号化に切り替える。切り替えられなければ送らない（ポート 587 が多い）
 * - opportunistic: サーバーが対応していれば暗号化し、していなければ暗号化せずに送る（組織の中の中継サーバー向け）
 */
export type MailSecurity = 'tls' | 'starttls' | 'opportunistic';

/** 管理画面で決めるメールの設定。パスワードは含まない */
export interface MailSettings {
  /** SMTP サーバーの名前。空ならメールを送らない */
  host: string;
  port: number;
  security: MailSecurity;
  /** SMTP の認証のユーザー名。空なら認証しない */
  username: string;
  /** 差出人のメールアドレス */
  fromAddress: string;
  /** 差出人の名前。空なら付けない */
  fromName: string;
}

/** メールを渡すのに使う接続先。url は認証のパスワードを含むので、ログや応答に出さない */
export interface MailConnection {
  /** SMTP サーバーの URL（例: smtps://user:pass@mail.example.com:465） */
  url: string;
  from: { address: string; name: string };
}

/** 設定とパスワードから接続先を作る */
export function mailConnectionOf(settings: MailSettings, password: string): MailConnection {
  const { host, port, security, username, fromAddress, fromName } = settings;
  const auth =
    username === '' ? '' : `${encodeURIComponent(username)}:${encodeURIComponent(password)}@`;
  return {
    url: `${security === 'tls' ? 'smtps' : 'smtp'}://${auth}${host}:${port}${security === 'starttls' ? '?requireTLS=true' : ''}`,
    from: { address: fromAddress, name: fromName },
  };
}

/**
 * メールを渡せなかったわけ。
 * - unreachable: サーバーが見つからないか、つながらない
 * - encryption: 暗号化した通信を始められない（証明書を信頼できないなど）
 * - auth: ユーザー名かパスワードが違う
 * - refused: つながったが、サーバーが差出人か宛先かメールを受け取らなかった
 * - other: そのほか
 */
export type MailFailureReason = 'unreachable' | 'encryption' | 'auth' | 'refused' | 'other';

/** 接続先にメールを渡せなかった。元のエラーは cause */
export class MailDeliveryError extends Error {
  constructor(
    readonly reason: MailFailureReason,
    /** サーバーの返事（例: 535 5.7.8 Authentication failed）。返事をもらう前の失敗なら null */
    readonly response: string | null,
    cause: unknown,
  ) {
    super('メールをサーバーに渡せませんでした', { cause });
  }
}

/** メールの設定をまだ決めていないので送れない */
export class MailNotConfiguredError extends Error {
  constructor() {
    super('メールのサーバーを設定していないので、メールを送れません');
  }
}
