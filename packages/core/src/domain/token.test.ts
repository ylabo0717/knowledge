import { describe, expect, it } from 'vitest';
import { hasScope, shouldMarkUsed, type TokenScope } from './token.js';

describe('hasScope', () => {
  it.each<[TokenScope[], TokenScope, boolean]>([
    [['notes:read'], 'notes:read', true],
    [['notes:read'], 'notes:write', false],
    [['notes:write'], 'notes:write', true],
    // 書き込み可は読み取りも含む
    [['notes:write'], 'notes:read', true],
    // 下書きまで（notes:draft）は読み取りを含み、公開や共有の変更は含まない
    [['notes:draft'], 'notes:read', true],
    [['notes:draft'], 'notes:draft', true],
    [['notes:draft'], 'notes:write', false],
    [['notes:write'], 'notes:draft', true],
    [['notes:read'], 'notes:draft', false],
    // 下書きへの提案は、読み取りを含むが、下書きは書けない。書けるトークンも、足さなければ提案はできない
    [['notes:suggest'], 'notes:suggest', true],
    [['notes:suggest'], 'notes:read', true],
    [['notes:suggest'], 'notes:draft', false],
    [['notes:suggest'], 'notes:write', false],
    [['notes:read'], 'notes:suggest', false],
    [['notes:draft'], 'notes:suggest', false],
    [['notes:write'], 'notes:suggest', false],
    [['notes:draft', 'notes:suggest'], 'notes:suggest', true],
    // 利用の統計は、ノートの読み取りと別
    [['usage:read'], 'usage:read', true],
    [['usage:read'], 'notes:read', false],
    [['notes:write'], 'usage:read', false],
    [[], 'notes:read', false],
  ])('%j で %s を求めると %s', (scopes, required, expected) => {
    expect(hasScope(scopes, required)).toBe(expected);
  });
});

describe('shouldMarkUsed', () => {
  const now = new Date('2026-11-28T10:00:00+09:00');
  const ago = (ms: number) => new Date(now.getTime() - ms);

  it.each<[string, boolean, Date | null]>([
    ['まだ使っていない', true, null],
    ['前の記録からちょうど 1 分', true, ago(60_000)],
    ['前の記録から 1 分より前', true, ago(61_000)],
    ['前の記録から 1 分たっていない', false, ago(59_999)],
    ['前の記録と同じ時刻', false, ago(0)],
    // ほかの API サーバーの時計が進んでいて、記録が now より後のとき
    ['前の記録が now より後', false, ago(-5_000)],
  ])('%s なら記録するか: %s', (_, expected, lastUsedAt) => {
    expect(shouldMarkUsed(lastUsedAt, now)).toBe(expected);
  });
});
