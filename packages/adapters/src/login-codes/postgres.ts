import type { LoginCodeRepository, SsoIdentity } from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { and, eq, gt, lte } from 'drizzle-orm';
import { newChallenge, newLoginCode, sha256 } from './secrets.js';

const { loginCodes, loginLinks } = schema;

/** そのアドレスに送ったコードと、発行したリンクを消す。ユーザーの変更と同じトランザクションで呼ぶ */
export async function deleteLoginCodes(tx: Pick<Db, 'delete'>, email: string) {
  await tx.delete(loginCodes).where(eq(loginCodes.email, email));
  await tx.delete(loginLinks).where(eq(loginLinks.email, email));
}

const usableLink = (token: string, now: Date) =>
  and(eq(loginLinks.tokenHash, sha256(token)), gt(loginLinks.expiresAt, now));

/**
 * ログインのコード。認証のモジュールが持つテーブル（login_codes）を読み書きする。
 * コードも秘密の値もハッシュ値だけを保存し、アドレスを主キーにして最新の 1 つだけを持つ
 */
export class PostgresLoginCodeRepository implements LoginCodeRepository {
  constructor(private readonly db: Db) {}

  async issue(
    email: string,
    expiresAt: Date,
    sso?: SsoIdentity,
  ): Promise<{ challenge: string; code: string }> {
    const challenge = newChallenge();
    const code = newLoginCode();
    const row = {
      challengeHash: sha256(challenge),
      codeHash: sha256(code),
      expiresAt,
      // 置き換えるときに、前のコードの値を残さない
      ssoIssuer: sso?.issuer ?? null,
      ssoSubject: sso?.subject ?? null,
    };
    await this.db
      .insert(loginCodes)
      .values({ email, ...row })
      .onConflictDoUpdate({ target: loginCodes.email, set: row });
    return { challenge, code };
  }

  async find(
    challenge: string,
    now: Date,
  ): Promise<{ email: string; sso: SsoIdentity | null } | null> {
    const [row] = await this.db
      .select({
        email: loginCodes.email,
        issuer: loginCodes.ssoIssuer,
        subject: loginCodes.ssoSubject,
      })
      .from(loginCodes)
      .where(and(eq(loginCodes.challengeHash, sha256(challenge)), gt(loginCodes.expiresAt, now)));
    if (row === undefined) return null;
    const { email, issuer, subject } = row;
    return { email, sso: issuer === null || subject === null ? null : { issuer, subject } };
  }

  async consume(challenge: string, code: string, now: Date): Promise<string | null> {
    // 1 文で照合して消すので、同時に使われても返すのは 1 回だけ。コードはハッシュ値どうしを DB で比べる
    const [row] = await this.db
      .delete(loginCodes)
      .where(
        and(
          eq(loginCodes.challengeHash, sha256(challenge)),
          eq(loginCodes.codeHash, sha256(code)),
          gt(loginCodes.expiresAt, now),
        ),
      )
      .returning({ email: loginCodes.email });
    return row?.email ?? null;
  }

  async issueLink(email: string, expiresAt: Date): Promise<string> {
    const token = newChallenge();
    const row = { tokenHash: sha256(token), expiresAt };
    await this.db
      .insert(loginLinks)
      .values({ email, ...row })
      .onConflictDoUpdate({ target: loginLinks.email, set: row });
    return token;
  }

  async findLink(token: string, now: Date): Promise<string | null> {
    const [row] = await this.db
      .select({ email: loginLinks.email })
      .from(loginLinks)
      .where(usableLink(token, now));
    return row?.email ?? null;
  }

  async consumeLink(token: string, now: Date): Promise<string | null> {
    const [row] = await this.db
      .delete(loginLinks)
      .where(usableLink(token, now))
      .returning({ email: loginLinks.email });
    return row?.email ?? null;
  }

  async deleteExpired(now: Date): Promise<number> {
    await this.db.delete(loginLinks).where(lte(loginLinks.expiresAt, now));
    const deleted = await this.db
      .delete(loginCodes)
      .where(lte(loginCodes.expiresAt, now))
      .returning({ email: loginCodes.email });
    return deleted.length;
  }
}
