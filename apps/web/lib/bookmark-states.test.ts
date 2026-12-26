import { ORPCError } from '@orpc/client';
import { describe, expect, it } from 'vitest';
import { jaErrorText, wordsIn } from '../i18n/testing';
import { bookmarkFailure, isStaleFeedback } from './bookmark-states';

describe('押したボタンの下の結果の文（isStaleFeedback）', () => {
  it('出したときの状態と、いまの状態が食い違えば古い（ほかのボタンで変えた）', () => {
    expect(isStaleFeedback({ kind: 'none' }, true)).toBe(false);
    expect(isStaleFeedback({ kind: 'saved', bookmarked: true }, true)).toBe(false);
    expect(isStaleFeedback({ kind: 'saved', bookmarked: true }, false)).toBe(true);
    expect(isStaleFeedback({ kind: 'removed', bookmarked: false }, true)).toBe(true);
    const failed = { kind: 'failed', message: 'm', login: null, bookmarked: false } as const;
    expect(isStaleFeedback(failed, false)).toBe(false);
    expect(isStaleFeedback(failed, true)).toBe(true);
  });
});

describe('ブックマークできなかったときの知らせ（bookmarkFailure）', () => {
  it('ログインが切れていたら、ログインし直してから押し直すよう伝える', () => {
    const error = new ORPCError('UNAUTHORIZED', { status: 401, message: 'ログインしていない' });
    expect(bookmarkFailure(error, true, wordsIn('Bookmark'), jaErrorText)).toEqual({
      message: 'ログインの有効期限が切れました。ログインし直してから、もう一度押してください。',
      relogin: true,
    });
  });

  it('ノートが読めなくなっていたら（非公開・ゴミ箱）、読み込み直すよう伝える', () => {
    const error = new ORPCError('NOT_FOUND', { status: 404, message: '見つからない' });
    for (const want of [true, false]) {
      expect(bookmarkFailure(error, want, wordsIn('Bookmark'), jaErrorText)).toEqual({
        message:
          'このノートは閲覧できなくなりました（公開範囲が変更されたか、ゴミ箱に移されました）。ページを再読み込みしてください。',
        relogin: false,
      });
    }
  });

  it('ほかにサーバーが断ったわけは、そのまま出す', () => {
    const error = new ORPCError('FORBIDDEN', { status: 403, message: '承認を待っています' });
    expect(bookmarkFailure(error, true, wordsIn('Bookmark'), jaErrorText)).toEqual({
      message: '承認を待っています',
      relogin: false,
    });
  });

  it('届かなかった・サーバーで問題が起きたなら、通信を確かめて押し直すよう伝える（何度送っても同じ結果になる）', () => {
    for (const error of [
      new TypeError('Failed to fetch'),
      new ORPCError('INTERNAL_SERVER_ERROR', { status: 500, message: '内部のわけ' }),
    ]) {
      expect(bookmarkFailure(error, true, wordsIn('Bookmark'), jaErrorText)).toEqual({
        message: 'ブックマークできませんでした。通信状況を確認して、もう一度押してください。',
        relogin: false,
      });
      expect(bookmarkFailure(error, false, wordsIn('Bookmark'), jaErrorText)).toEqual({
        message: 'ブックマークを外せませんでした。通信状況を確認して、もう一度押してください。',
        relogin: false,
      });
    }
  });
});
