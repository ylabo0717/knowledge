import { expect, it } from 'vitest';
import { adminUsersPath, adminUsersQuery } from './admin-users';

it('URL の条件を読み、同じ条件のパスに戻す', () => {
  const query = { q: 'a&b', filter: 'disabled', cursor: 'c1' } as const;
  expect(adminUsersQuery(query)).toEqual(query);
  expect(adminUsersPath(query)).toBe('/admin?q=a%26b&filter=disabled&cursor=c1');
  expect(adminUsersPath({})).toBe('/admin');
});

it('知らない値・空白だけの言葉・重ねた値は無視して絞らない', () => {
  expect(adminUsersQuery({ q: ' ', filter: 'unknown', cursor: ['a', 'b'] })).toEqual({});
});
