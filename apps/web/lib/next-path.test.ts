import { describe, expect, it } from 'vitest';
import { loginPath, safeNextPath } from './next-path';

describe('safeNextPath', () => {
  it.each([
    ['/notes/1', '/notes/1'],
    ['/notes/1/edit?x=1#h', '/notes/1/edit?x=1#h'],
    ['/', '/'],
  ])('同じサイトのパス %s はそのまま返す', (next, expected) => {
    expect(safeNextPath(next)).toBe(expected);
  });

  it.each([
    ['なし', null],
    ['空', ''],
    ['ほかのサイトの URL', 'https://evil.example/'],
    ['スキームを省いた URL', '//evil.example/'],
    ['バックスラッシュ', '/\\evil.example/'],
    ['間にタブ', '/\t/evil.example/'],
    ['ドットで崩したパス', '/.//evil.example/'],
    ['相対パス', 'notes/1'],
    ['javascript: の URL', 'javascript:alert(1)'],
  ])('%s はトップ（/）にする', (_, next) => {
    expect(safeNextPath(next)).toBe('/');
  });
});

describe('loginPath', () => {
  it('ログインのあとに戻るパスを next に入れ、safeNextPath で取り出せる', () => {
    const path = '/notes/1/edit?x=1';
    const url = new URL(loginPath(path), 'http://localhost');

    expect(url.pathname).toBe('/login');
    expect(safeNextPath(url.searchParams.get('next'))).toBe(path);
  });
});
