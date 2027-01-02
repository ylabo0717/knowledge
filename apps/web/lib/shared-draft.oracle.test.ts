import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { jaNoteWords } from '../i18n/testing';
import type { ApiClient } from './api';
import {
  findTodayNote,
  ownNotesPath,
  ownNotesQuery,
  sharedDraftText,
  todayNote,
} from './own-notes';

const people = [
  { id: 'a', handle: 'a', displayName: 'A&B', disabled: false },
  { id: 'b', handle: 'b', displayName: '佐藤', disabled: false },
  { id: 'c', handle: 'c', displayName: '無効', disabled: true },
];
oracleProperty({
  id: 'daily-sharing',
  owns: [
    'lib/own-notes.ts#sharedDraftText',
    'lib/own-notes.ts#todayNote',
    'lib/own-notes.ts#findTodayNote',
  ],
  law: {
    statement:
      '今日のメモは日付で探し、現在の共同編集者だけを開く前に知らせる。表示名や共同編集の有無で移り先は変えない。',
    authority: 'Issue #349 P05',
    limits:
      '日本時間の午前0時の前後、改題済みの原稿、共同編集者2人と無効な人の組み合わせ。別件の保存先はブラウザーで照合。',
  },
  histories: [false, true].flatMap((tomorrow) =>
    Array.from({ length: 8 }, (_, mask) => ({ tomorrow, mask })),
  ),
  label: ({ tomorrow, mask }) => `${tomorrow}/${mask}`,
  model: ({ tomorrow, mask }) => {
    if (tomorrow) return [null, '/notes/new?dailyDate=2026-12-22'];
    const text = [
      null,
      'A&Bさんと下書きを共有中',
      '佐藤さんと下書きを共有中',
      'A&B、佐藤さんと下書きを共有中',
    ];
    return [text[mask % 4], '/me/notes/memo'];
  },
  driver: async ({ tomorrow, mask }, observe) => {
    const now = new Date(tomorrow ? '2026-12-21T15:00:00Z' : '2026-12-21T14:59:59Z');
    const api = {
      me: {
        get: async () => ({ timeZone: 'Asia/Tokyo' }),
        notes: {
          list: async ({ dailyDate, limit }: { dailyDate: string; limit: number }) => {
            if (limit !== 1) throw new Error('取得件数');
            return {
              notes:
                dailyDate === '2026-12-21'
                  ? [
                      {
                        id: 'memo',
                        title: 'シフト',
                        coEditors: people.filter((_, i) => mask & (1 << i)),
                      },
                    ]
                  : [],
            };
          },
        },
      },
    } as unknown as ApiClient;
    try {
      const found = await todayNote(api, tomorrow ? '2026-12-22' : '2026-12-21');
      observe('入口', [
        sharedDraftText(found?.coEditors, jaNoteWords),
        await findTodayNote(api, now),
      ]);
    } catch (error) {
      observe('入口', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('入口', '共有相手と行き先', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '共同編集者がいても名前を見せない',
      history: { enumerated: 'false/1' },
      law: '共有相手と行き先',
      corrupt: () => [{ checkpoint: '入口', value: [null, '/me/notes/memo'] }],
    },
  ],
});

oracleProperty({
  id: 'daily-list',
  owns: ['lib/own-notes.ts#ownNotesQuery', 'lib/own-notes.ts#ownNotesPath'],
  law: {
    statement: '自分のメモの日付だけを一覧と個別画面で引き継ぎ、共同編集には持ち込まない。',
    authority: 'Issue #349 P01・P02',
    limits: '日付の境界、共同編集、記号を含む検索とタグ。日付と本文の照合は接続口と実画面で確認。',
  },
  histories: ['all', 'changed', 'co_editing'].flatMap((state) =>
    ['', '1969-12-31', '1970-01-01', '2028-02-29', '2026-02-29', '9999-12-31'].map((dailyDate) => ({
      state,
      dailyDate,
    })),
  ),
  label: ({ state, dailyDate }) => `${state}/${dailyDate}`,
  model: ({ state, dailyDate }) => [
    state !== 'co_editing' && ['1970-01-01', '2028-02-29', '9999-12-31'].includes(dailyDate)
      ? dailyDate
      : null,
    'a&b',
    'C++',
    state,
    null,
  ],
  driver: ({ state, dailyDate }, observe) => {
    try {
      const query = ownNotesQuery({ state, dailyDate, q: 'a&b', tag: 'C++' });
      const path = new URL(ownNotesPath(query, 'note'), 'https://example.com');
      const shared = ownNotesPath({ ...query, state: 'co_editing', dailyDate });
      observe('一覧', [
        path.searchParams.get('dailyDate'),
        path.searchParams.get('q'),
        path.searchParams.get('tag'),
        path.searchParams.get('state') ?? 'all',
        new URL(shared, 'https://example.com').searchParams.get('dailyDate'),
      ]);
    } catch (error) {
      observe('一覧', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('一覧', '日付と検索条件', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '改題したメモの日付を落とす',
      history: { enumerated: 'all/2028-02-29' },
      law: '日付と検索条件',
      corrupt: () => [{ checkpoint: '一覧', value: [null, 'a&b', 'C++', 'all', null] }],
    },
  ],
});
