import { ORPCError } from '@orpc/client';
import { describe, expect, it } from 'vitest';
import { jaErrorText, wordsIn } from '../i18n/testing';
import { apiErrorText } from './api-error-message';
import {
  canWriteNotes,
  isExpired,
  issueErrorText,
  PERMISSIONS,
  permissionLabel,
} from './token-display';

describe('API トークンの表示', () => {
  it('書き込み可（notes:write）があれば「書き込み可」、下書きまで（notes:draft）なら「下書きまで」、読み取りだけなら「読み取りのみ」', () => {
    expect(permissionLabel(['notes:read'], wordsIn('TokenPermission'))).toBe('読み取りのみ');
    expect(permissionLabel(['notes:draft'], wordsIn('TokenPermission'))).toBe('下書きまで');
    expect(permissionLabel(['notes:write'], wordsIn('TokenPermission'))).toBe('書き込み可');
    expect(permissionLabel(['notes:read', 'notes:write'], wordsIn('TokenPermission'))).toBe(
      '書き込み可',
    );
  });

  it('発行するときに選ぶ権限は、読み取り、提案、下書き、書き込みの順に、前の権限でできることを含む', () => {
    const scopes = (value: string) => PERMISSIONS.find((p) => p.value === value)?.scopes;
    expect(PERMISSIONS.map(({ value }) => value).slice(0, 4)).toEqual([
      'read',
      'suggest',
      'draft',
      'write',
    ]);
    expect(scopes('suggest')).toEqual(['notes:suggest']);
    expect(scopes('draft')).toEqual(['notes:draft', 'notes:suggest']);
    expect(scopes('write')).toEqual(['notes:write', 'notes:suggest']);
  });

  it('下書きに提案できるだけ（notes:suggest）なら「修正提案まで」。読み取りや統計だけとは見せず、書き込みを戻す対象にもしない', () => {
    const label = (scopes: Parameters<typeof permissionLabel>[0]) =>
      permissionLabel(scopes, wordsIn('TokenPermission'));
    expect(label(['notes:suggest'])).toBe('修正提案まで');
    expect(label(['notes:read', 'notes:suggest'])).toBe('修正提案まで');
    expect(label(['notes:suggest', 'usage:read'])).toBe('修正提案まで・統計');
    expect(label(['notes:suggest', 'notes:draft'])).toBe('下書きまで');
    expect(canWriteNotes(['notes:suggest'])).toBe(false);
  });

  it('下書きまでのトークンも書き込めるので、書き込みを戻す対象にする。読み取りと統計だけなら対象にしない', () => {
    expect(canWriteNotes(['notes:draft'])).toBe(true);
    expect(canWriteNotes(['notes:write'])).toBe(true);
    expect(canWriteNotes(['notes:read', 'usage:read'])).toBe(false);
  });

  it('利用の統計（usage:read）は、ノートの権限と並べて出す', () => {
    expect(permissionLabel(['usage:read'], wordsIn('TokenPermission'))).toBe('統計のみ');
    expect(permissionLabel(['usage:read', 'notes:read'], wordsIn('TokenPermission'))).toBe(
      '読み取り・統計',
    );
    expect(permissionLabel(['usage:read', 'notes:write'], wordsIn('TokenPermission'))).toBe(
      '書き込み可・統計',
    );
    expect(permissionLabel(['usage:read', 'notes:draft'], wordsIn('TokenPermission'))).toBe(
      '下書きまで・統計',
    );
  });

  it('統計のトークンを発行できないときは、管理者だけが発行できると伝える。ほかのエラーは共通の説明にする', () => {
    const refused = (code: string, status: number) =>
      new ORPCError(code, { defined: true, status });
    const forbidden = refused('FORBIDDEN', 403);
    expect(issueErrorText(forbidden, wordsIn('IssueToken'), jaErrorText)).toBe(
      '利用状況の統計を読み取るトークンは、管理者だけが発行できます',
    );
    expect(
      issueErrorText(
        forbidden,
        wordsIn('IssueToken', 'en'),
        apiErrorText(wordsIn('ApiErrors', 'en')),
      ),
    ).toBe('Only admins can create tokens that read usage statistics');
    expect(issueErrorText(refused('UNAUTHORIZED', 401), wordsIn('IssueToken'), jaErrorText)).toBe(
      'ログインの有効期限が切れました。別のタブでログインし直してから、もう一度試してください。',
    );
    expect(issueErrorText(new ORPCError('BAD_REQUEST'), wordsIn('IssueToken'), jaErrorText)).toBe(
      '発行できませんでした。名前を確認して、もう一度試してください。',
    );
    // 届かなかったとき
    expect(
      issueErrorText(new Error('Failed to fetch'), wordsIn('IssueToken'), jaErrorText),
    ).toContain('発行できたかどうかを確認できませんでした');
  });

  it('有効期限ちょうどから期限切れ。期限がなければ切れない', () => {
    const now = new Date('2026-11-28T10:00:00+09:00');
    const at = (ms: number) => ({ expiresAt: new Date(now.getTime() + ms).toISOString() });
    expect(isExpired(at(1), now)).toBe(false);
    expect(isExpired(at(0), now)).toBe(true);
    expect(isExpired(at(-1), now)).toBe(true);
    expect(isExpired({ expiresAt: null }, now)).toBe(false);
  });
});
