import type { LoginCodeRepository } from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/**
 * ログインのコードの接続口に共通のテスト。
 * どの実装も、このテストを通ること。create はテストごとに呼び、テストはそれぞれ別のアドレスを使う。
 */
export function describeLoginCodeRepository(
  name: string,
  create: () => Promise<LoginCodeRepository>,
) {
  describe(`LoginCodeRepository: ${name}`, () => {
    const t0 = new Date('2026-12-15T10:00:00.123+09:00');
    const end = new Date(t0.getTime() + 10 * 60 * 1000);
    const email = () => `user-${crypto.randomUUID().slice(0, 8)}@example.com`;
    /** code と違う 6 桁 */
    const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

    it('6 桁の数字のコードと、推測できない長さの秘密の値を作る。秘密の値でアドレスを引ける', async () => {
      const repository = await create();
      const e = email();
      const { challenge, code } = await repository.issue(e, end);
      expect(code).toMatch(/^\d{6}$/);
      expect(challenge.length).toBeGreaterThanOrEqual(43);
      expect(await repository.find(challenge, t0)).toEqual({ email: e, sso: null });
      expect(await repository.find('no-such-challenge', t0)).toBeNull();
    });

    it('コードが合えば消してアドレスを返し、2 回目は null', async () => {
      const repository = await create();
      const e = email();
      const { challenge, code } = await repository.issue(e, end);
      expect(await repository.consume(challenge, code, t0)).toBe(e);
      expect(await repository.consume(challenge, code, t0)).toBeNull();
      expect(await repository.find(challenge, t0)).toBeNull();
    });

    it('SSO の ID を付けて作ったコードは、その ID も返す。ログインのコードに置き換えると残らない', async () => {
      const repository = await create();
      const e = email();
      const sso = { issuer: 'https://idp.example.com', subject: 's-1' };
      const link = await repository.issue(e, end, sso);
      expect(await repository.find(link.challenge, t0)).toEqual({ email: e, sso });
      const login = await repository.issue(e, end);
      expect(await repository.find(login.challenge, t0)).toEqual({ email: e, sso: null });
      expect(await repository.find(link.challenge, t0)).toBeNull();
    });

    it('違うコードでは消さずに null。そのあと正しいコードは使える', async () => {
      const repository = await create();
      const { challenge, code } = await repository.issue(email(), end);
      expect(await repository.consume(challenge, wrong(code), t0)).toBeNull();
      expect(await repository.consume('no-such-challenge', code, t0)).toBeNull();
      expect(await repository.consume(challenge, code, t0)).not.toBeNull();
    });

    it('期限ちょうどから、引けず使えない', async () => {
      const repository = await create();
      const { challenge, code } = await repository.issue(email(), end);
      expect(await repository.find(challenge, end)).toBeNull();
      expect(await repository.consume(challenge, code, end)).toBeNull();
    });

    it('同じアドレスにもう一度作ると、前のコードは使えなくなる。ほかのアドレスのコードはそのまま', async () => {
      const repository = await create();
      const e = email();
      const other = await repository.issue(email(), end);
      const first = await repository.issue(e, end);
      const second = await repository.issue(e, end);
      expect(second.challenge).not.toBe(first.challenge);
      expect(await repository.find(first.challenge, t0)).toBeNull();
      expect(await repository.consume(first.challenge, first.code, t0)).toBeNull();
      expect(await repository.consume(second.challenge, second.code, t0)).toBe(e);
      expect(await repository.consume(other.challenge, other.code, t0)).not.toBeNull();
    });

    it('同時に使っても、アドレスを返すのは 1 回だけ', async () => {
      const repository = await create();
      const { challenge, code } = await repository.issue(email(), end);
      const results = await Promise.all(
        [1, 2, 3, 4].map(() => repository.consume(challenge, code, t0)),
      );
      expect(results.filter((r) => r !== null)).toHaveLength(1);
    });

    it('リンクの秘密の値は、期限の前に 1 回だけアドレスに替えられる。コードには影響しない', async () => {
      const repository = await create();
      const e = email();
      const { challenge, code } = await repository.issue(e, end);
      const token = await repository.issueLink(e, end);
      expect(token.length).toBeGreaterThanOrEqual(43);
      expect(await repository.consumeLink('no-such-token', t0)).toBeNull();
      expect(await repository.consumeLink(challenge, t0)).toBeNull();
      expect(await repository.consumeLink(token, end)).toBeNull();
      expect(await repository.findLink(token, end)).toBeNull();
      expect(await repository.findLink(token, t0)).toBe(e);
      const results = await Promise.all([1, 2, 3].map(() => repository.consumeLink(token, t0)));
      expect(results.filter((r) => r !== null)).toEqual([e]);
      expect(await repository.findLink(token, t0)).toBeNull();
      expect(await repository.consume(challenge, code, t0)).toBe(e);
    });

    it('同じアドレスのリンクを作り直すと、前のリンクは使えない。期限の切れたリンクは消える', async () => {
      const repository = await create();
      const e = email();
      const first = await repository.issueLink(e, end);
      const second = await repository.issueLink(e, end);
      const expired = await repository.issueLink(email(), t0);
      await repository.deleteExpired(t0);
      expect(await repository.consumeLink(first, t0)).toBeNull();
      expect(await repository.consumeLink(expired, new Date(0))).toBeNull();
      expect(await repository.consumeLink(second, t0)).toBe(e);
    });

    it('期限が now 以前のコードだけを消し、消した数を返す', async () => {
      const repository = await create();
      const expired = await repository.issue(email(), t0);
      const alive = await repository.issue(email(), end);
      expect(await repository.deleteExpired(t0)).toBeGreaterThanOrEqual(1);
      expect(await repository.consume(expired.challenge, expired.code, new Date(0))).toBeNull();
      expect(await repository.find(alive.challenge, t0)).not.toBeNull();
    });
  });
}
