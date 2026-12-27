import { describe, expect, it } from 'vitest';
import { type HomeList, homeListPath, homeLists, homePosition, homeTabs } from './home-lists';

/** パス（/?…）のクエリを、Next.js の searchParams と同じ形にする */
function query(path: string): Record<string, string | string[]> {
  const params = new URLSearchParams(path.slice(path.indexOf('?') + 1));
  const result: Record<string, string | string[]> = {};
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    const [first] = values;
    result[key] = values.length === 1 && first !== undefined ? first : values;
  }
  return result;
}

const lists = Object.keys(homeLists) as HomeList[];

describe('トップの一覧の切り替え', () => {
  it('何も付けないトップは「すべての更新」の先頭を出し、切り替えは表の順に並ぶ', () => {
    const position = homePosition({});
    expect(position).toEqual({ list: 'updates', cursors: {} });
    expect(homeTabs(position)).toEqual([
      { list: 'updates', href: '/', current: true },
      { list: 'unread', href: '/?list=unread', current: false },
      { list: 'feed', href: '/?list=feed', current: false },
      { list: 'following', href: '/?list=following', current: false },
    ]);
  });

  it('どの一覧の、どの位置のパスも、開くと同じ一覧の同じ位置を出す', () => {
    for (const list of lists) {
      for (const cursor of [undefined, 'c2']) {
        const position = homePosition(query(homeListPath(list, { cursor })));
        expect(position.list).toBe(list);
        expect(position.cursors[list]).toBe(cursor);
      }
    }
  });

  it('切り替えを入れる前の /?cursor= は「すべての更新」の続き、/?feed= はフィードの続きを出す', () => {
    expect(homePosition(query('/?cursor=n2'))).toEqual({
      list: 'updates',
      cursors: { updates: 'n2' },
    });
    expect(homePosition(query('/?feed=f2'))).toEqual({ list: 'feed', cursors: { feed: 'f2' } });
  });

  it('前の URL に 2 つの位置があれば「すべての更新」を出し、フィードへの切り替えはフィードの位置から続ける（位置を混ぜない）', () => {
    const position = homePosition(query('/?feed=f2&cursor=n2'));
    expect(position).toEqual({ list: 'updates', cursors: { updates: 'n2', feed: 'f2' } });
    expect(homeTabs(position)).toEqual([
      { list: 'updates', href: '/?cursor=n2', current: true },
      { list: 'unread', href: '/?list=unread', current: false },
      { list: 'feed', href: '/?list=feed&feed=f2', current: false },
      { list: 'following', href: '/?list=following', current: false },
    ]);
  });

  it('続きのパスは、出している一覧の位置だけを持ち、ほかの一覧の位置は送らない', () => {
    const position = homePosition(query('/?feed=f2&cursor=n2'));
    expect(homeListPath(position.list, { cursor: 'n3' })).toBe('/?cursor=n3');
    expect(homeListPath('feed', { cursor: 'f3' })).toBe('/?list=feed&feed=f3');
  });

  it('フィードを出しているときは、「すべての更新」への切り替えはその先頭へ', () => {
    expect(homeTabs(homePosition(query('/?list=feed&feed=f2')))).toEqual([
      { list: 'updates', href: '/', current: false },
      { list: 'unread', href: '/?list=unread', current: false },
      { list: 'feed', href: '/?list=feed&feed=f2', current: true },
      { list: 'following', href: '/?list=following', current: false },
    ]);
  });

  it('「フォロー中」からも、いつでも「すべての更新」の先頭へ戻れる。フォロー中の続きは following に持つ', () => {
    const position = homePosition(query('/?list=following&following=w2'));
    expect(position).toEqual({ list: 'following', cursors: { following: 'w2' } });
    expect(homeTabs(position)).toEqual([
      { list: 'updates', href: '/', current: false },
      { list: 'unread', href: '/?list=unread', current: false },
      { list: 'feed', href: '/?list=feed', current: false },
      {
        list: 'following',
        href: '/?list=following&following=w2',
        current: true,
      },
    ]);
  });

  it('「未読」の続きは unread に持ち、「すべての更新」の位置と混ぜない', () => {
    const position = homePosition(query('/?list=unread&unread=u2'));
    expect(position).toEqual({ list: 'unread', cursors: { unread: 'u2' } });
    expect(homeTabs(position).slice(0, 2)).toEqual([
      { list: 'updates', href: '/', current: false },
      { list: 'unread', href: '/?list=unread&unread=u2', current: true },
    ]);
  });

  it('AI 生成を除いたまま、一覧を切り替えても続きへ進んでも除き続ける。知らない値では除かない', () => {
    const position = homePosition(query('/?feed=f2&list=feed&aiGenerated=hide'));
    expect(position).toEqual({ list: 'feed', cursors: { feed: 'f2' }, aiGenerated: 'hide' });
    expect(homeTabs(position).map(({ href }) => href)).toEqual([
      '/?aiGenerated=hide',
      '/?list=unread&aiGenerated=hide',
      '/?list=feed&feed=f2&aiGenerated=hide',
      '/?list=following&aiGenerated=hide',
    ]);
    expect(homePosition({ aiGenerated: 'only' }).aiGenerated).toBeUndefined();
    expect(homePosition({ aiGenerated: ['hide', 'hide'] }).aiGenerated).toBeUndefined();
  });

  it('知らない一覧の名前や、同じ名前を 2 度付けた値は使わない', () => {
    expect(homePosition({ list: 'popular' })).toEqual({ list: 'updates', cursors: {} });
    expect(homePosition({ list: ['feed', 'updates'], cursor: ['a', 'b'] })).toEqual({
      list: 'updates',
      cursors: {},
    });
  });
});
