import {
  databaseUrlFromEnv,
  PostgresLoginCodeRepository,
  PostgresUserRepository,
  systemClock,
  webOriginFromEnv,
} from '@knowledge/adapters';
import { issueLoginLink, LOGIN_CODE_LIFETIME_MS, parseAddressList } from '@knowledge/core';
import { createDb } from '@knowledge/db';
import { getLogger, setupLogger } from '@knowledge/logger';
import { logUncaught } from '@knowledge/logger/uncaught';

/**
 * 管理者が 1 回だけログインできるリンクを発行して、標準出力に書く（deploy/README.md「メールを使わずにログインする」）。
 * メールのサーバーを設定する前の最初のログインと、設定の間違いで入れなくなったときに使う
 */
setupLogger();
logUncaught(getLogger(['login-link']));

function fail(message: string): void {
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}

async function main(email: string | undefined): Promise<void> {
  if (email === undefined) return fail('管理者のメールアドレスを引数に渡してください');
  // 発行すると前のリンクは使えなくなるので、設定の誤りは発行する前に見つける
  const origin = webOriginFromEnv(process.env);
  const { db, close } = createDb(databaseUrlFromEnv(process.env));
  try {
    const token = await issueLoginLink(
      {
        users: new PostgresUserRepository(db),
        loginCodes: new PostgresLoginCodeRepository(db),
        clock: systemClock,
        adminEmails: parseAddressList(process.env.ADMIN_EMAILS),
      },
      email,
    );
    if (token === null) {
      return fail(
        'リンクを発行できません。ADMIN_EMAILS にあるアドレスか、管理者のアドレスを渡してください（無効のユーザーと承認待ちのユーザーには発行できません）',
      );
    }
    // 秘密の値は # の後ろに置く。ブラウザーがサーバーへ送らないので、アクセスログに残らない
    process.stdout.write(
      `${origin}/login/link#${token}\n\nこのリンクで 1 回だけログインできます（${LOGIN_CODE_LIFETIME_MS / 60_000} 分間有効）。ほかの人に渡さないでください。\n`,
    );
  } finally {
    await close();
  }
}

await main(process.argv[2]);
