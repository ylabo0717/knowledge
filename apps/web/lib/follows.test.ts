import { ORPCError } from '@orpc/client';
import { describe, expect, it } from 'vitest';
import { jaErrorText, jaNoteWords, wordsIn } from '../i18n/testing';
import type { MyFollows } from './api';
import {
  applyChoice,
  choiceOf,
  choicesFor,
  type FollowSubject,
  followChoice,
  followFailure,
  followReasonLinks,
  followRows,
  reconcile,
} from './follows';

const t = wordsIn('Follow');

const sato = { id: 'u1', handle: 'sato', displayName: '佐藤 花子', disabled: false };
const suzuki = { id: 'u2', handle: 'suzuki', displayName: '鈴木 一郎', disabled: false };

describe('カードの掲載理由（followReasonLinks）', () => {
  it('書いた人を先に、タグはノートのタグの順に並べ、それぞれフォローをやめられる人・タグのページへ', () => {
    expect(
      followReasonLinks(
        { author: sato },
        { author: true, tags: ['csv', 'ci/cd'] },
        jaNoteWords,
        wordsIn('NoteItem'),
      ),
    ).toEqual([
      { label: '佐藤 花子 をフォロー', href: '/users/sato' },
      { label: 'タグ「csv」をフォロー', href: '/tags/csv' },
      { label: 'タグ「ci/cd」をフォロー', href: '/tags/ci%2Fcd' },
    ]);
  });

  it('英語では、これからする操作ではなく、フォローしているというわけに読める文にする', () => {
    const labels = followReasonLinks(
      { author: sato },
      { author: true, tags: ['csv'] },
      jaNoteWords,
      wordsIn('NoteItem', 'en'),
    ).map(({ label }) => label);
    expect(labels).toEqual(['Following 佐藤 花子', 'Following the tag “csv”']);
  });

  it('タグだけで当たったノートには、書いた人を出さない', () => {
    expect(
      followReasonLinks(
        { author: sato },
        { author: false, tags: ['csv'] },
        jaNoteWords,
        wordsIn('NoteItem'),
      ),
    ).toEqual([{ label: 'タグ「csv」をフォロー', href: '/tags/csv' }]);
  });
});

describe('フォローかミュートか（followChoice）', () => {
  const follows = {
    tags: [{ name: 'GitHub Copilot', followedAt: '2026-12-17T00:00:00Z' }],
    mutedTags: [{ name: '日報', mutedAt: '2026-12-17T00:00:00Z' }],
    authors: [{ ...sato, followedAt: '2026-12-17T00:00:00Z' }],
    mutedAuthors: [{ ...suzuki, mutedAt: '2026-12-17T00:00:00Z' }],
    mutedNotes: [],
  };

  it('タグは URL に書いたままの表記でも、表記をそろえて比べる', () => {
    expect(followChoice(follows, { kind: 'tag', tag: 'github　copilot' })).toBe('follow');
    expect(followChoice(follows, { kind: 'tag', tag: 'csv' })).toBeNull();
  });

  it('ミュートしているタグと人は mute', () => {
    expect(followChoice(follows, { kind: 'tag', tag: '日報' })).toBe('mute');
    expect(followChoice(follows, { kind: 'author', handle: 'suzuki' })).toBe('mute');
  });

  it('人はユーザー名で比べる', () => {
    expect(followChoice(follows, { kind: 'author', handle: 'sato' })).toBe('follow');
    expect(followChoice(follows, { kind: 'author', handle: 'Sato' })).toBeNull();
  });
});

describe('設定の「フォローとミュート」の行', () => {
  const tag = (name: string): FollowSubject => ({ kind: 'tag', tag: name });
  const author: FollowSubject = { kind: 'author', ...sato };
  const at = (day: number) => `2026-12-${day}T00:00:00Z`;
  const follows = (given: Partial<MyFollows> = {}): MyFollows => ({
    tags: [
      { name: 'react', followedAt: at(20) },
      { name: 'csv', followedAt: at(10) },
    ],
    mutedTags: [{ name: '日報', mutedAt: at(18) }],
    authors: [{ ...sato, followedAt: at(15) }],
    mutedAuthors: [],
    mutedNotes: [],
    ...given,
  });
  const following = (target: FollowSubject) => ({ target, listed: 'follow', on: true });
  const rows = followRows(follows());

  it('人とタグを混ぜて、フォロー・ミュートした新しい順に並べる', () => {
    const muted = (target: FollowSubject) => ({ target, listed: 'mute', on: true });
    const given = follows({ mutedAuthors: [{ ...suzuki, mutedAt: at(16) }] });
    expect(followRows(given)).toEqual([
      following(tag('react')),
      muted(tag('日報')),
      muted({ kind: 'author', ...suzuki }),
      following(author),
      following(tag('csv')),
    ]);
  });

  it('ミュートしたノートも、人とタグに混ぜて新しい順に並べ、解除した行を残し、元に戻せる', () => {
    const note = { id: 'n1', title: '定例のメモ', author: suzuki };
    const given = follows({ mutedNotes: [{ ...note, mutedAt: at(16) }] });
    const target: FollowSubject = { kind: 'note', ...note };
    const noteRows = followRows(given);
    expect(noteRows.map((row) => row.target)).toEqual([
      tag('react'),
      tag('日報'),
      target,
      author,
      tag('csv'),
    ]);
    expect(choiceOf(noteRows, target)).toBe('mute');
    // 読み直すと一覧から消えるが、解除した行として残す
    const released = reconcile(applyChoice(noteRows, target, null), follows());
    expect(released[2]).toEqual({ target, listed: 'mute', on: false });
    expect(applyChoice(released, target, 'mute')).toEqual(noteRows);
  });

  it('選べるのは、人とタグはフォローとミュート、ノートはミュートだけ、無効になった人はなし', () => {
    expect(choicesFor(tag('csv'))).toEqual(['follow', 'mute']);
    expect(choicesFor(author)).toEqual(['follow', 'mute']);
    expect(choicesFor({ kind: 'note', id: 'n1', title: '題', author: sato })).toEqual(['mute']);
    expect(choicesFor({ ...author, disabled: true })).toEqual([]);
  });

  it('解除した行は同じ所に残し、もう一度押すと同じ所で元に戻る', () => {
    const released = applyChoice(rows, author, null);
    expect(released.map((row) => row.on)).toEqual([true, true, false, true]);
    expect(choiceOf(released, author)).toBeNull();
    expect(applyChoice(released, author, 'follow')).toEqual(rows);
  });

  it('もう一方に入れ替えた行は、1 行のまま先頭に移る', () => {
    const swapped = applyChoice(applyChoice(rows, tag('csv'), null), tag('csv'), 'mute');
    expect(swapped).toEqual([
      { target: tag('csv'), listed: 'mute', on: true },
      ...rows.slice(0, 3),
    ]);
    expect(choiceOf(swapped, tag('csv'))).toBe('mute');
  });

  it('並んでいない相手（検索の結果）は、どちらでもなく、押すと先頭に足す', () => {
    expect(choiceOf(rows, tag('go'))).toBeNull();
    expect(applyChoice(rows, tag('go'), 'follow')).toEqual([following(tag('go')), ...rows]);
  });

  describe('読み直して届いた一覧に合わせる（reconcile）', () => {
    it('変わっていなければ、そのまま', () => {
      expect(reconcile(rows, follows())).toEqual(rows);
    });

    it('一覧から消えた行は解除した行として残し、いまある行の順番は変えない', () => {
      const released = applyChoice(rows, tag('react'), null);
      const next = follows({ tags: [{ name: 'csv', followedAt: at(10) }], mutedTags: [] });
      expect(reconcile(released, next)).toEqual([
        { target: tag('react'), listed: 'follow', on: false },
        { target: tag('日報'), listed: 'mute', on: false },
        following(author),
        following(tag('csv')),
      ]);
    });

    it('届いた一覧が正：解除した行がまたフォローされていれば戻し、ほかの画面でミュートに替えた行はミュートに移す', () => {
      const released = applyChoice(rows, tag('react'), null);
      const next = follows({
        tags: [{ name: 'react', followedAt: at(22) }],
        mutedTags: [{ name: 'csv', mutedAt: at(21) }],
      });
      const synced = reconcile(released, next);
      expect(choiceOf(synced, tag('react'))).toBe('follow');
      expect(synced.at(-1)).toEqual({ target: tag('csv'), listed: 'mute', on: true });
    });

    it('新しい行は新しい順に先頭へ足し、人の名前は届いたものにする', () => {
      const next = follows({
        tags: [
          { name: 'go', followedAt: at(23) },
          { name: 'rust', followedAt: at(22) },
          ...follows().tags,
        ],
        authors: [{ ...sato, displayName: '鈴木 花子', followedAt: at(15) }],
      });
      expect(reconcile(rows, next)).toEqual([
        following(tag('go')),
        following(tag('rust')),
        ...rows.slice(0, 2),
        following({ kind: 'author', ...sato, displayName: '鈴木 花子' }),
        ...rows.slice(3),
      ]);
    });
  });
});

describe('フォローできなかったときの知らせ（followFailure）', () => {
  it('ログインが切れたら、ログインし直させる', () => {
    expect(
      followFailure(
        new ORPCError('UNAUTHORIZED', { status: 401, message: 'x' }),
        'follow',
        true,
        t,
        jaErrorText,
      ),
    ).toEqual({
      message: 'ログインの有効期限が切れました。ログインし直してから、もう一度押してください。',
      relogin: true,
    });
  });

  it('API が断ったわけ（自分・無効になった人）はそのまま出す', () => {
    const error = new ORPCError('CANNOT_FOLLOW', { status: 422, message: 'フォローできません' });
    expect(followFailure(error, 'follow', true, t, jaErrorText)).toEqual({
      message: 'フォローできません',
      relogin: false,
    });
  });

  it('通信が切れたかサーバーで問題が起きたら、内部のわけは出さずに押し直させる', () => {
    const error = new ORPCError('INTERNAL_SERVER_ERROR', { status: 500, message: '内部のわけ' });
    expect(followFailure(error, 'follow', true, t, jaErrorText).message).toBe(
      'フォローできませんでした。通信状況を確認して、もう一度押してください。',
    );
    expect(
      followFailure(new TypeError('fetch failed'), 'mute', false, t, jaErrorText).message,
    ).toBe('ミュートを解除できませんでした。通信状況を確認して、もう一度押してください。');
  });
});
