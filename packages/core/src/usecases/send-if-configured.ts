import { MailNotConfiguredError } from '../domain/mail-server.js';
import type { Mail, Mailer } from '../ports/index.js';

/**
 * 承認の依頼など、届かなくても操作を進めてよい知らせを送る。メールの設定がなければ送らずに進める
 * （メールを使わない運用で、承認などが止まらないように）。設定があって送れなければ投げる
 */
export async function sendIfConfigured(mailer: Mailer, mail: Mail): Promise<void> {
  try {
    await mailer.send(mail);
  } catch (error) {
    if (!(error instanceof MailNotConfiguredError)) throw error;
  }
}
