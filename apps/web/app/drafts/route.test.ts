import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { GET } from './route';

vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`移す先 ${path}`);
  },
}));

const open = (params: Record<string, string>) => () =>
  GET(new NextRequest(`http://localhost:3000/drafts?${new URLSearchParams(params)}`));

it('自分のノートへ、検索の言葉と一致のしかたを引き継いで移す。下書きの一覧の続きの位置は使えないので捨てる', () => {
  expect(open({})).toThrow(/^移す先 \/me\/notes$/);
  expect(open({ q: 'a b', match: 'literal', cursor: 'c' })).toThrow(
    /^移す先 \/me\/notes\?q=a\+b&match=literal$/,
  );
});
