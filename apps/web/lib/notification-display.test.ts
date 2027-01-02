import { describe, expect, it } from 'vitest';
import { jaNoteWords, wordsIn } from '../i18n/testing';
import type { FollowNews, Notification } from './api';
import {
  followNewsBreakdown,
  followNewsReadThrough,
  notificationLines,
  notificationPath,
  notificationText,
  shownThrough,
  unseenBadge,
} from './notification-display';

const bob = { id: 'u-2', handle: 'bob', displayName: '田中', disabled: false };
const base = {
  id: 'nt-1',
  at: '2026-12-22T01:00:00Z',
  read: false,
  note: { id: 'n-1', title: '手順' },
};
const reaction = (over: Partial<Extract<Notification, { kind: 'comment' | 'reply' }>> = {}) =>
  ({
    ...base,
    kind: 'comment',
    commentId: 'c-23',
    actor: bob,
    actorType: 'human',
    excerpt: '直りました',
    quoteExcerpt: null,
    ...over,
  }) as Notification;
const like = (count: number, onComment = false): Notification => ({
  ...base,
  kind: 'like',
  count,
  onComment,
  commentId: onComment ? 'c-2' : null,
  excerpt: onComment ? '直りました' : '',
});
const mention = (onComment: boolean): Notification => ({
  ...base,
  kind: 'mention',
  actor: bob,
  actorType: 'human',
  excerpt: '@alice 見てください',
  quoteExcerpt: null,
  onComment,
  commentId: onComment ? 'c-2' : null,
});
const shared: Notification = { ...base, kind: 'shared', actor: bob };
const invited: Notification = { ...base, kind: 'invited', actor: bob };
const suggested: Notification = { ...base, kind: 'suggested', actor: bob };
const decided = (outcome: 'applied' | 'declined' | 'handled'): Notification => ({
  ...base,
  kind: 'suggestion_decided',
  outcome,
});
const link = (titles: string[]): Notification => ({
  ...base,
  kind: 'link',
  actor: bob,
  actorType: 'human',
  links: titles.map((title, i) => ({ id: `n-${i + 2}`, title })),
});

describe('通知の文（notificationText）', () => {
  it('だれが何をしたかを 1 文にする', () => {
    expect(notificationText(reaction(), jaNoteWords, wordsIn('Notifications'))).toBe(
      '田中さんが「手順」にコメントしました',
    );
    expect(
      notificationText(reaction({ kind: 'reply' }), jaNoteWords, wordsIn('Notifications')),
    ).toBe('田中さんが「手順」であなたのコメントに返信しました');
    expect(notificationText(mention(false), jaNoteWords, wordsIn('Notifications'))).toBe(
      '田中さんが「手順」であなたにメンションしました',
    );
    expect(notificationText(invited, jaNoteWords, wordsIn('Notifications'))).toBe(
      '田中さんがあなたを「手順」の共同編集者に追加しました',
    );
    expect(notificationText(shared, jaNoteWords, wordsIn('Notifications'))).toBe(
      '田中さんが「手順」を読める人にあなたを指定しました',
    );
    expect(notificationText(link(['CSV']), jaNoteWords, wordsIn('Notifications'))).toBe(
      '田中さんが「手順」から「CSV」にリンクしました',
    );
    expect(notificationText(link(['CSV', '']), jaNoteWords, wordsIn('Notifications'))).toBe(
      '田中さんが「手順」から「CSV」「無題」にリンクしました',
    );
  });

  it('修正提案は、届いたときは送った人を、決まったときは結果だけを書く', () => {
    const text = (item: Notification) =>
      notificationText(item, jaNoteWords, wordsIn('Notifications'));
    expect(text(suggested)).toBe('田中さんが「手順」の修正を提案しました');
    expect(text(decided('applied'))).toBe('「手順」へのあなたの修正提案が下書きに反映されました');
    expect(text(decided('declined'))).toBe('「手順」へのあなたの修正提案は見送られました');
    expect(text(decided('handled'))).toBe('「手順」へのあなたの修正提案が対応済みになりました');
  });

  it('いいねは、押した人を書かずに数を書く', () => {
    expect(notificationText(like(1), jaNoteWords, wordsIn('Notifications'))).toBe(
      '「手順」にいいねが付きました',
    );
    expect(notificationText(like(3), jaNoteWords, wordsIn('Notifications'))).toBe(
      '「手順」にいいねが 3 件付きました',
    );
    expect(notificationText(like(1, true), jaNoteWords, wordsIn('Notifications'))).toBe(
      '「手順」へのあなたのコメントにいいねが付きました',
    );
    expect(notificationText(like(3, true), jaNoteWords, wordsIn('Notifications'))).toBe(
      '「手順」へのあなたのコメントにいいねが 3 件付きました',
    );
  });

  it('AI が書いたものは「（AI）」を添え、無効になった人は利用を終了したユーザーとする', () => {
    expect(
      notificationText(reaction({ actorType: 'agent' }), jaNoteWords, wordsIn('Notifications')),
    ).toBe('田中さん（AI）が「手順」にコメントしました');
    expect(
      notificationText(
        reaction({ actor: { ...bob, disabled: true } }),
        jaNoteWords,
        wordsIn('Notifications'),
      ),
    ).toBe('利用を終了したユーザーさんが「手順」にコメントしました');
  });
});

describe('通知を押したときの行き先（notificationPath）', () => {
  it('コメントと返信と、コメントのメンションといいねは対象の発言、届いた修正提案は編集画面、ほかはノートの先頭', () => {
    expect(notificationPath(reaction())).toBe('/notes/n-1?comment=c-23');
    expect(notificationPath(reaction({ kind: 'reply', commentId: 'c-24' }))).toBe(
      '/notes/n-1?comment=c-24',
    );
    expect(notificationPath(mention(true))).toBe('/notes/n-1?comment=c-2');
    expect(notificationPath(mention(false))).toBe('/notes/n-1');
    expect(notificationPath(shared)).toBe('/notes/n-1');
    expect(notificationPath(like(1))).toBe('/notes/n-1');
    expect(notificationPath(like(1, true))).toBe('/notes/n-1?comment=c-2');
    expect(notificationPath(link(['CSV']))).toBe('/notes/n-1');
    expect(notificationPath(suggested)).toBe('/notes/n-1/edit');
    expect(notificationPath(decided('applied'))).toBe('/notes/n-1');
  });
});

describe('ベルの印（unseenBadge）', () => {
  it('0 件なら出さず、99 件を超えたら 99+ にする', () => {
    expect(unseenBadge(0)).toBeNull();
    expect(unseenBadge(1)).toBe('1');
    expect(unseenBadge(99)).toBe('99');
    expect(unseenBadge(100)).toBe('99+');
  });
});

describe('フォロー中の新着のまとめ', () => {
  const news = (over: Partial<FollowNews> = {}): FollowNews => ({
    count: 4,
    at: '2026-12-22T02:00:00Z',
    through: 7,
    tags: [],
    authors: [],
    ...over,
  });
  const at = (id: string, iso: string): Notification => ({ ...like(1), id, at: iso });
  const items = [at('a', '2026-12-22T03:00:00Z'), at('b', '2026-12-22T01:00:00Z')];
  const ids = (page: Parameters<typeof notificationLines>[0]) =>
    notificationLines(page).map((line) => line.id);

  it('通知の間の、日時の順の所に 1 行で並べる。新着がなければ通知だけ', () => {
    expect(ids({ items, followed: news() })).toEqual(['a', 'followed', 'b']);
    expect(ids({ items, followed: news({ at: '2026-12-22T00:00:00Z' }) })).toEqual([
      'a',
      'b',
      'followed',
    ]);
    expect(ids({ items: [], followed: news() })).toEqual(['followed']);
    expect(ids({ items, followed: null })).toEqual(['a', 'b']);
  });

  it('文は件数で、押すとトップの「フォロー中」を開く', () => {
    const [line] = notificationLines({ items: [], followed: news() });
    expect(line && notificationText(line, jaNoteWords, wordsIn('Notifications'))).toBe(
      'フォロー中の新着が 4 件',
    );
    expect(line && notificationPath(line)).toBe('/?list=following');
  });

  it('内訳は多い順に 3 つまでで、残りは「ほか」', () => {
    const tags = [
      { name: 'react', count: 3 },
      { name: 'csv', count: 1 },
    ];
    const authors = [{ author: bob, count: 2 }];
    expect(followNewsBreakdown({ tags, authors }, jaNoteWords, wordsIn('Notifications'))).toBe(
      'react 3 件・田中さん 2 件・csv 1 件',
    );
    expect(
      followNewsBreakdown(
        { tags: [...tags, { name: 'mysql', count: 1 }], authors },
        jaNoteWords,
        wordsIn('Notifications'),
      ),
    ).toBe('react 3 件・田中さん 2 件・csv 1 件・ほか');
  });

  it('「フォロー中」を開くとまとめの位置まで既読にする。一覧を読み込めなければ既読にしない', () => {
    const list = { items: [] };
    expect(followNewsReadThrough(list, { followed: news() })).toBe(7);
    expect(followNewsReadThrough(null, { followed: news() })).toBeUndefined();
    expect(followNewsReadThrough(list, { followed: null })).toBeUndefined();
    expect(followNewsReadThrough(list, null)).toBeUndefined();
  });

  it('見たことにするのは、並べた先頭の通知とまとめの位置まで', () => {
    expect(shownThrough({ items, followed: news() })).toEqual({ through: 'a', followedThrough: 7 });
    expect(shownThrough({ items: [], followed: news() })).toEqual({ followedThrough: 7 });
    expect(shownThrough({ items, followed: null })).toEqual({ through: 'a' });
    expect(shownThrough({ items: [], followed: null })).toBeUndefined();
  });
});
