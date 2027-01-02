import { describe, expect, it } from 'vitest';
import { type DomainEvent, eventTarget, nextDeliveryAt, orderKeyOf } from './event.js';

const now = new Date('2026-12-21T10:00:00.000+09:00');

const published: DomainEvent = {
  type: 'note.published',
  noteId: 'n-1',
  revisionId: 'r-1',
  feed: 'new',
  authorType: 'human',
  firstPost: false,
  shared: true,
  at: now.toISOString(),
};

describe('orderKeyOf', () => {
  it('ノートの状態を変えたイベントは、ノートごとに同じ鍵にする', () => {
    const events: DomainEvent[] = [
      published,
      { type: 'note.revision_created', noteId: 'n-1', revisionId: 'r-1' },
      { type: 'note.visibility_changed', noteId: 'n-1' },
      { type: 'note.status_changed', noteId: 'n-1' },
      { type: 'note.trashed', noteId: 'n-1' },
      { type: 'note.restored', noteId: 'n-1' },
      { type: 'note.purged', noteId: 'n-1' },
    ];
    expect(new Set(events.map(orderKeyOf))).toEqual(new Set(['note:n-1']));
    expect(orderKeyOf({ type: 'note.trashed', noteId: 'n-2' })).toBe('note:n-2');
  });

  it('コメント・いいね・修正提案・原稿の確認の依頼・添付のイベントは、同じノートのものでもそれぞれ別の鍵にする（ノートの状態の反映を待たせない）', () => {
    expect(
      [
        { type: 'comment.posted', noteId: 'n-1', commentId: 'c-1' },
        { type: 'comment.posted', noteId: 'n-1', commentId: 'c-2' },
        // 編集のイベントは、同じコメントを書いたイベントのあとに配る
        { type: 'comment.edited', noteId: 'n-1', commentId: 'c-2' },
        { type: 'comment.deleted', noteId: 'n-1', commentId: 'c-2' },
        { type: 'note.liked', noteId: 'n-1', userId: 'u-1' },
        { type: 'note.liked', noteId: 'n-1', userId: 'u-2' },
        { type: 'comment.liked', noteId: 'n-1', commentId: 'c-2', userId: 'u-1' },
        // 大勢への知らせを作れなくても、非公開化やゴミ箱の反映を待たせない
        { type: 'note.first_shared', noteId: 'n-1' },
        { type: 'suggestion.changed', noteId: 'n-1', suggestionId: 's-1' },
        { type: 'suggestion.changed', noteId: 'n-1', suggestionId: 's-2' },
        { type: 'peer_review.requested', noteId: 'n-1', reviewId: 'p-1' },
        // 確認済みの知らせは、同じ依頼の知らせのあとに配る
        { type: 'peer_review.confirmed', noteId: 'n-1', reviewId: 'p-1' },
        { type: 'attachment.content_read', attachmentId: 'a-1' },
        // 消したイベントは、同じ添付の中身を読めたイベントのあとに配る（消した添付の文字を索引に戻さない）
        { type: 'attachment.deleted', attachmentId: 'a-1' },
      ].map((event) => orderKeyOf(event as DomainEvent)),
    ).toEqual([
      'comment:c-1',
      'comment:c-2',
      'comment:c-2',
      'comment:c-2',
      'like:n-1:u-1',
      'like:n-1:u-2',
      'like:c-2:u-1',
      'first_shared:n-1',
      'suggestion:s-1',
      'suggestion:s-2',
      'peer_review:p-1',
      'peer_review:p-1',
      'attachment:a-1',
      'attachment:a-1',
    ]);
  });
});

describe('eventTarget', () => {
  it('ノートのイベントといいねはノート、コメントはコメント、添付の中身は添付ファイルを返す', () => {
    expect(eventTarget(published)).toEqual({ kind: 'note', id: 'n-1' });
    expect(eventTarget({ type: 'note.liked', noteId: 'n-1', userId: 'u-1' })).toEqual({
      kind: 'note',
      id: 'n-1',
    });
    expect(eventTarget({ type: 'comment.posted', noteId: 'n-1', commentId: 'c-1' })).toEqual({
      kind: 'comment',
      id: 'c-1',
    });
    expect(eventTarget({ type: 'comment.edited', noteId: 'n-1', commentId: 'c-1' })).toEqual({
      kind: 'comment',
      id: 'c-1',
    });
    expect(eventTarget({ type: 'attachment.content_read', attachmentId: 'a-1' })).toEqual({
      kind: 'attachment',
      id: 'a-1',
    });
    expect(eventTarget({ type: 'attachment.deleted', attachmentId: 'a-1' })).toEqual({
      kind: 'attachment',
      id: 'a-1',
    });
  });
});

describe('nextDeliveryAt', () => {
  it('続けて失敗するほど間をあけ、10 回目の失敗で null（隔離）にする', () => {
    const minutes = Array.from({ length: 10 }, (_, i) => {
      const next = nextDeliveryAt(i + 1, now);
      return next === null ? null : (next.getTime() - now.getTime()) / 60_000;
    });
    expect(minutes).toEqual([1, 2, 4, 8, 16, 32, 60, 60, 60, null]);
  });
});
