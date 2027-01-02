import { ORPCError } from '@orpc/client';
import { describe, expect, it } from 'vitest';
import { jaErrorText, wordsIn } from '../i18n/testing';
import type { ApiClient } from './api';
import {
  findTodayNote,
  groupByUpdated,
  listedAs,
  openTasksPath,
  ownNoteLabels,
  ownNotesPath,
  ownNotesQuery,
  ownNoteTime,
  paneScrollTop,
  pinFailure,
  taskAssigneeIn,
} from './own-notes';

const TOKYO = 'Asia/Tokyo';
// 日本時間の 2026-12-22 10:00
const now = new Date('2026-12-22T01:00:00Z');

describe('ownNotesQuery と ownNotesPath', () => {
  it('URL の絞り込みを読み、知らない値と空の値は絞らない', () => {
    expect(ownNotesQuery({ state: 'private', tag: '定例', cursor: 'c' })).toEqual({
      state: 'private',
      tag: '定例',
      cursor: 'c',
    });
    expect(ownNotesQuery({ state: 'x', tag: ' ', cursor: ['a', 'b'] })).toEqual({ state: 'all' });
  });

  it('検索の言葉と、既定（番号の途中にも一致）でない一致のしかたを持つ。言葉がなければ一致のしかたも持たない', () => {
    expect(ownNotesQuery({ q: '予算 会議', match: 'literal' })).toEqual({
      state: 'all',
      q: '予算 会議',
      match: 'literal',
    });
    expect(ownNotesQuery({ q: '予算', match: 'partial' })).toEqual({ state: 'all', q: '予算' });
    expect(ownNotesQuery({ q: '予算', match: 'x' })).toEqual({ state: 'all', q: '予算' });
    expect(ownNotesQuery({ q: ' ', match: 'literal' })).toEqual({ state: 'all' });
    expect(ownNotesPath({ state: 'all', q: 'a b', match: 'partial' })).toBe('/me/notes?q=a+b');
    // 検索の結果のページから移るときは、同じ番号の下書きだけのまま続きを読む
    const whole = { state: 'all', q: 'ERR_42', match: 'all' } as const;
    expect(ownNotesPath(whole)).toBe('/me/notes?q=ERR_42&match=all');
    expect(ownNotesQuery({ q: 'ERR_42', match: 'all' })).toEqual(whole);
  });

  it('既定のすべては URL に書かず、読んだものと同じ絞り込みに戻る', () => {
    expect(ownNotesPath({ state: 'all' })).toBe('/me/notes');
    expect(ownNotesPath({ state: 'private' }, 'n-1')).toBe('/me/notes/n-1?state=private');
    const query = {
      state: 'unpublished',
      tag: 'c&d',
      q: '50% & 100%',
      match: 'literal',
      cursor: 'x=1',
    } as const;
    const params = new URL(ownNotesPath(query), 'http://localhost').searchParams;
    expect(ownNotesQuery(Object.fromEntries(params))).toEqual(query);
  });
});

describe('groupByUpdated', () => {
  it('日本時間の日付で、今日・過去 7 日・過去 30 日・それより前に分け、空の組は出さない', () => {
    const notes = [
      '2026-12-22T00:59:00Z',
      '2026-12-21T15:00:00Z', // 日本時間の今日の 0 時
      '2026-12-21T14:59:00Z', // 日本時間の昨日
      '2026-12-14T15:00:00Z', // 7 日前
      '2026-12-14T14:59:00Z', // 8 日前
      '2026-11-21T14:59:00Z', // 31 日前
    ].map((updatedAt) => ({ updatedAt, pinned: false }));
    expect(groupByUpdated(notes, now, TOKYO)).toEqual([
      { key: 'today', notes: notes.slice(0, 2) },
      { key: 'week', notes: notes.slice(2, 4) },
      { key: 'month', notes: notes.slice(4, 5) },
      { key: 'older', notes: notes.slice(5) },
    ]);
    expect(groupByUpdated(notes.slice(5), now, TOKYO).map((g) => g.key)).toEqual(['older']);
  });

  it('留めたノートは、日付によらず先頭の「ピン留め」にまとめる', () => {
    const old = { updatedAt: '2026-01-05T00:00:00Z', pinned: true };
    const today = { updatedAt: '2026-12-22T00:59:00Z', pinned: false };
    expect(groupByUpdated([old, today], now, TOKYO)).toEqual([
      { key: 'pinned', notes: [old] },
      { key: 'today', notes: [today] },
    ]);
  });
});

describe('ownNoteTime', () => {
  it('今日なら時刻、今年なら月日、去年より前は年月日を日本時間で出す', () => {
    // 同じ時刻でも、全体設定の時間帯がニューヨークなら、まだ 21 日の 20 時
    expect(
      ownNoteTime('2026-12-21T15:05:00Z', now, { locale: 'ja', timeZone: 'America/New_York' }),
    ).toBe('10:05 EST');
    expect(ownNoteTime('2026-12-21T15:05:00Z', now, { locale: 'ja', timeZone: TOKYO })).toBe(
      '0:05 JST',
    );
    expect(ownNoteTime('2026-12-21T14:59:00Z', now, { locale: 'ja', timeZone: TOKYO })).toBe(
      '12月21日',
    );
    expect(ownNoteTime('2025-12-31T14:59:00Z', now, { locale: 'ja', timeZone: TOKYO })).toBe(
      '2025年12月31日',
    );
  });

  it('英語の画面では、英語の書き方で出す', () => {
    // 時刻と AM の間の空白は、実行環境の版で文字が違う
    expect(ownNoteTime('2026-12-21T15:05:00Z', now, { locale: 'en', timeZone: TOKYO })).toMatch(
      /^12:05\sAM JST$/,
    );
    expect(ownNoteTime('2026-12-21T14:59:00Z', now, { locale: 'en', timeZone: TOKYO })).toBe(
      'December 21',
    );
    expect(ownNoteTime('2025-12-31T14:59:00Z', now, { locale: 'en', timeZone: TOKYO })).toBe(
      'December 31, 2025',
    );
  });
});

describe('ownNoteLabels', () => {
  it('公開したことのあるノートにだけ公開範囲を付け、公開していない変更があれば添える', () => {
    const note = {
      publishedRevision: 1,
      visibility: 'public',
      hasUnpublishedChanges: false,
    } as const;
    expect(ownNoteLabels(note, wordsIn('OwnNotes'))).toEqual(['公開中']);
    expect(
      ownNoteLabels(
        { ...note, visibility: 'private', hasUnpublishedChanges: true },
        wordsIn('OwnNotes'),
      ),
    ).toEqual(['非公開', '未公開の変更']);
    expect(ownNoteLabels({ ...note, visibility: 'restricted' }, wordsIn('OwnNotes'))).toEqual([
      '指定した人だけ',
    ]);
    expect(
      ownNoteLabels(
        { ...note, publishedRevision: null, hasUnpublishedChanges: true },
        wordsIn('OwnNotes'),
      ),
    ).toEqual([]);
  });
});

describe('listedAs', () => {
  const note = { version: 3, publishedRevision: 1, visibility: 'public' } as const;

  it('保存・公開・公開範囲の変更のどれかで変わり、変えていなければ同じ', () => {
    const before = listedAs(note);
    expect(listedAs({ ...note })).toBe(before);
    expect(listedAs({ ...note, version: 4 })).not.toBe(before);
    expect(listedAs({ ...note, publishedRevision: 2 })).not.toBe(before);
    expect(listedAs({ ...note, visibility: 'private' })).not.toBe(before);
  });
});

describe('paneScrollTop', () => {
  it('同じ一覧なら前に見ていた送り位置を引き継ぎ、続きや絞り込みを替えたら先頭から見せる', () => {
    const saved = { view: '?tag=a', top: 300 };
    expect(paneScrollTop({ saved, view: '?tag=a', height: 500, row: null })).toBe(300);
    expect(paneScrollTop({ saved, view: '?tag=b', height: 500, row: null })).toBe(0);
    expect(paneScrollTop({ saved: undefined, view: '', height: 500, row: null })).toBe(0);
  });

  it('開いているノートの行が見えていれば動かさず、上か下に外れていれば行の上端まで送る', () => {
    const at = (top: number) => ({ top, bottom: top + 80 });
    const saved = { view: '', top: 300 };
    const top = (row: { top: number; bottom: number }) =>
      paneScrollTop({ saved, view: '', height: 500, row });
    expect(top(at(300))).toBe(300);
    expect(top(at(720))).toBe(300);
    expect(top(at(721))).toBe(721);
    expect(top(at(299))).toBe(299);
  });
});

describe('ピン留めを変えられなかったときの文（pinFailure）', () => {
  it('ノートがもうなければ（ゴミ箱に移したなど）、読み込み直すよう伝える', () => {
    const error = new ORPCError('NOT_FOUND', { status: 404, message: '見つからない' });
    for (const want of [true, false]) {
      expect(pinFailure(error, want, wordsIn('PinButton'), jaErrorText)).toBe(
        'このノートはもう一覧にありません。ページを再読み込みしてください。',
      );
    }
  });

  it('ほかにサーバーが断ったわけは、そのまま出す', () => {
    const error = new ORPCError('FORBIDDEN', { status: 403, message: '承認を待っています' });
    expect(pinFailure(error, true, wordsIn('PinButton'), jaErrorText)).toBe('承認を待っています');
  });

  it('届かなかった・サーバーで問題が起きたなら、しようとしたことを添えて、押し直すよう伝える', () => {
    for (const error of [
      new TypeError('Failed to fetch'),
      new ORPCError('INTERNAL_SERVER_ERROR', { status: 500, message: '内部のエラー' }),
    ]) {
      expect(pinFailure(error, true, wordsIn('PinButton'), jaErrorText)).toBe(
        'ピン留めできませんでした。通信状況を確認して、もう一度押してください。',
      );
      expect(pinFailure(error, false, wordsIn('PinButton'), jaErrorText)).toBe(
        'ピン留めを外せませんでした。通信状況を確認して、もう一度押してください。',
      );
    }
  });
});

describe('未完了タスクの画面のパス（openTasksPath）', () => {
  it('続きの位置は、そのまま読めるように符号化して付ける', () => {
    expect(openTasksPath()).toBe('/me/notes/tasks');
    expect(openTasksPath('a+b=')).toBe('/me/notes/tasks?cursor=a%2Bb%3D');
  });

  it('担当は URL から同じ値に読み戻せ、知らない値は選んでいないとみなす', () => {
    for (const assignee of ['me', 'others', 'none'] as const) {
      const params = new URL(openTasksPath(undefined, 'Go', assignee), 'http://x').searchParams;
      expect(taskAssigneeIn(Object.fromEntries(params))).toBe(assignee);
    }
    expect(taskAssigneeIn({ assignee: 'bob' })).toBeUndefined();
    expect(taskAssigneeIn({ assignee: ['me', 'none'] })).toBeUndefined();
  });
});

/** 指定した日のメモと、日付を題にした通常のノートがある */
const apiWith = (day: string, timeZone = TOKYO) =>
  ({
    me: {
      get: async () => ({ timeZone }),
      notes: {
        list: async (query: { title?: string; dailyDate?: string }) => ({
          notes: query.title
            ? [{ id: 'ordinary' }]
            : query.dailyDate === day
              ? [{ id: 'n1', title: 'シフトメモ' }]
              : [],
        }),
      },
    },
  }) as unknown as ApiClient;

describe('今日のメモを開くパス（findTodayNote）', () => {
  it('今日のメモを改題しても日付を題にした通常のノートと取り違えず、一覧の右で開く', async () => {
    const api = apiWith('2026-12-22');
    expect(await findTodayNote(api, new Date('2026-12-22T01:00:00Z'))).toBe('/me/notes/n1');
  });

  it('なければ、今日の日付を題に入れた新しいノートを開く。日付は日本時間で変わる', async () => {
    const api = apiWith('2026-12-20');
    expect(await findTodayNote(api, new Date('2026-12-21T14:59:59Z'))).toBe(
      '/notes/new?dailyDate=2026-12-21',
    );
    expect(await findTodayNote(api, new Date('2026-12-21T15:00:00Z'))).toBe(
      '/notes/new?dailyDate=2026-12-22',
    );
  });

  it('今日は、押したときの全体設定の時間帯で決める', async () => {
    const api = apiWith('2026-12-20', 'America/New_York');
    expect(await findTodayNote(api, new Date('2026-12-21T15:00:00Z'))).toBe(
      '/notes/new?dailyDate=2026-12-21',
    );
  });

  it('時間帯を読めなければ、ほかの時間帯の日のメモを開かずに失敗にする', async () => {
    const api = apiWith('2026-12-20');
    api.me.get = (() => Promise.reject(new Error('503'))) as never;
    await expect(findTodayNote(api, new Date('2026-12-21T15:00:00Z'))).rejects.toThrow('503');
  });
});
