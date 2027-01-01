import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { wordsIn } from '../i18n/testing';
import { sameBookOrder } from './books';
import { changedTags } from './revision-diff';
import { firstFoundPage, retryCount, searchRetries } from './search-display';
import { createSharedToggles } from './shared-toggles';

const t = { text: wordsIn('SearchDisplay'), condition: wordsIn('SearchConditions') };
const money = [
  ['162,000', '162000'],
  ['1,200,000円', '1200000円'],
  ['12,340', '12340'],
  ['0,000', null],
  ['1,23', null],
  ['A162,000', null],
  ['162,000-A', null],
  ['1,2,300', null],
  ['', null],
] as const;
oracleProperty({
  id: 'amount-retry',
  owns: ['lib/search-display.ts#amountRetry'],
  law: {
    statement:
      '金額の桁区切りだけを外した再検索を、照合方法とブックマークの範囲を保って提案する。識別子は変えない。',
    authority: 'Issue #354 Q12',
    limits:
      'カンマで3桁ずつ区切った整数だけを入力した場合。円の有無と不正な区切り、記号を含む識別子を調べる。',
  },
  histories: money.flatMap(([q, amount]) =>
    (['all', 'hybrid'] as const).map((match) => ({ q, amount, match })),
  ),
  label: ({ q, match }) => match + q,
  model: ({ match, amount }) => (amount === null ? [] : [[amount, 'bookmarks', match, true]]),
  driver: ({ q, match }, observe) => {
    try {
      const links = searchRetries(
        { q, match, scope: 'bookmarks', sort: 'relevance', target: 'withAttachments' },
        t,
        false,
      );
      observe(
        '候補',
        links
          .map(({ label, path }) => ({
            label,
            params: new URL(path, 'https://example.org').searchParams,
          }))
          .filter(({ params }) => params.get('q') !== q && params.has('q'))
          .map(({ label, params }) => [
            params.get('q'),
            params.get('scope'),
            params.get('match'),
            label.includes(String(params.get('q'))),
          ]),
      );
    } catch (error) {
      observe('候補', String(error));
    }
  },
  check: (_, trace, expected) => differs('候補', '金額の再検索', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '桁区切りを残す',
      history: { enumerated: 'all162,000' },
      law: '金額の再検索',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: [] })),
    },
  ],
});
const ids = (s: string) => [...s].map((id) => ({ id }));
oracleProperty({
  id: 'book-order',
  owns: ['lib/books.ts#sameBookOrder'],
  law: {
    statement: '本の順序が変わったら、表示していた前後のリンクで移動しない。',
    authority: 'Issue #348 O10',
    limits: '3件の本を反転・入れ替え・削除・追加する。',
  },
  histories: ['abc', 'cba', 'bac', 'acb', 'ab', 'abcd', ''],
  label: (s) => s || '空',
  model: (s) => s === 'abc',
  driver: (s, observe) => {
    try {
      observe('目次', sameBookOrder(ids('abc'), ids(s)));
    } catch (error) {
      observe('目次', String(error));
    }
  },
  check: (_, trace, expected) => differs('目次', '本の並び', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '逆順を見落とす',
      history: { enumerated: 'cba' },
      law: '本の並び',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: true })),
    },
  ],
});
function only(left: string[], right: string[]) {
  const unique = new Set(left);
  for (const tag of right) unique.delete(tag);
  return [...unique];
}
const tags = [[], ['運用'], ['規程', '運用'], ['運用', '規程'], ['C++', '運用']];
oracleProperty({
  id: 'revision-tags',
  owns: ['lib/revision-diff.ts#changedTags'],
  law: {
    statement: '追加と削除を版ごとのタグから取り出す。順序だけの変化は追加・削除にしない。',
    authority: 'Issue #357 R06',
    limits: '空、共通のタグ、記号と並び替え。閲覧範囲はAPI側で検査。',
  },
  histories: tags.flatMap((before) => tags.map((after) => ({ before, after }))),
  label: ({ before, after }) => `${before.join(',')}→${after.join(',')}`,
  model: ({ before, after }) => ({
    added: only(after, before),
    removed: only(before, after),
  }),
  driver: ({ before, after }, observe) => {
    try {
      observe('差分', changedTags(before, after));
    } catch (error) {
      observe('差分', String(error));
    }
  },
  check: (_, trace, expected) => differs('差分', 'タグの増減', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '追加を隠す',
      history: { enumerated: '→運用' },
      law: 'タグの増減',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: { added: [], removed: [] } })),
    },
  ],
});
oracleProperty({
  id: 'bookmark-return',
  owns: ['lib/shared-toggles.ts#createSharedToggles'],
  law: {
    statement:
      '再表示時の読み込みより後に押したボタンを巻き戻さず、送信中の項目には触らない。照合で新たに外れたときだけ一覧を更新する。',
    authority: 'Issue #355 Q15 と shared-toggles.ts の二重送信防止',
    limits: '一覧の2件。通信中、応答後、操作なしに別タブの状態を反映。',
  },
  histories: [false, true].flatMap((saved) =>
    (['なし', '既に送信中', '送信中', '完了'] as const).flatMap((write) =>
      [undefined, true, false].map((initial) => ({ saved, write, initial })),
    ),
  ),
  label: ({ saved, write, initial }) => `${initial}/${saved}${write}`,
  model: ({ saved, write, initial }) => [
    write === 'なし' ? saved : !saved,
    true,
    write === '送信中' || write === '既に送信中',
    write === 'なし' && !saved && initial !== false,
  ],
  driver: async ({ saved, write, initial }, observe) => {
    const states = createSharedToggles();
    try {
      if (initial !== undefined) await states.send('a', initial, async () => initial);
      const reconcile = write === '既に送信中' ? null : states.reconcile(['a', 'b']);
      let answer = () => {};
      const response = new Promise<boolean>((resolve) => {
        answer = () => resolve(!saved);
      });
      const send = write === 'なし' ? null : states.send('a', !saved, () => response);
      if (write === '完了') {
        answer();
        await send;
      }
      const removed = (reconcile ?? states.reconcile(['a', 'b']))(saved ? ['a', 'b'] : ['b']);
      const sending = states.get('a')?.sending;
      answer();
      await send;
      observe('状態', [states.get('a')?.on, states.get('b')?.on, sending, removed]);
    } catch (error) {
      observe('状態', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('状態', '別タブとの照合', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '解除を見落とす',
      history: { enumerated: 'undefined/falseなし' },
      law: '別タブとの照合',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: [false, true, false, false] })),
    },
  ],
});

const widths = [
  ['１６２０００', '162000', true],
  ['０', '0', true],
  ['００1２', '0012', true],
  ['1234', null, false],
  ['１,２３４', '1,234', false],
  ['１ ２', '1 2', false],
  ['v１', 'v1', false],
  ['１２_A', '12_A', false],
  ['１２円', '12円', false],
  ['ｶﾅ', 'カナ', false],
  ['', null, false],
] as const;

oracleProperty({
  id: 'digit-retry',
  owns: ['lib/search-display.ts#widthRetry', 'lib/search-display.ts#searchRetries'],
  law: {
    statement:
      '言葉を半角にする候補は、ほかの条件を変えずに確かめる。件数を見せるのは数字だけの候補で、品番などには見せない。',
    authority: 'Issue #354 Q13',
    limits:
      '数字の混在、記号、カナ、空文字、4つの照合方法とブックマーク。実際の閲覧権限はAPIと実画面で調べる。',
  },
  histories: widths.flatMap(([q, expected, count]) =>
    (['literal', 'all', 'hybrid', 'partial'] as const).flatMap((match) =>
      (['all', 'bookmarks'] as const).map((scope) => ({ q, expected, count, match, scope })),
    ),
  ),
  label: ({ q, match, scope }) => [q, match, scope].join('/'),
  model: ({ q, expected, count, match, scope }) =>
    expected === null
      ? []
      : [
          {
            term: expected,
            label: count
              ? `半角の「${expected}」で検索`
              : `言葉を「${q}」から「${expected}」に変更（英数字は半角、カタカナは全角に統一）`,
            showsCount: count,
            query: {
              q: expected,
              cursor: undefined,
              match,
              scope,
              tag: '料金',
              aiGenerated: 'hide',
              author: 'taro',
              period: '7d',
              sort: 'relevance',
              target: 'withAttachments',
            },
          },
        ],
  driver: ({ q, match, scope }, observe) => {
    try {
      const links = searchRetries(
        {
          q,
          match,
          scope,
          sort: 'relevance',
          target: 'withAttachments',
          tag: '料金',
          aiGenerated: 'hide',
          author: 'taro',
          period: '7d',
          cursor: 'later',
        },
        t,
        true,
      );
      observe(
        '再検索',
        links.flatMap(({ label, path, query, showsCount }) => {
          const term = new URL(path, 'https://example.org').searchParams.get('q') ?? '';
          return term === q ? [] : [{ term, label, query, showsCount: showsCount ?? false }];
        }),
      );
    } catch (error) {
      observe('再検索', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('再検索', '同じ条件の数字', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '先頭の0を落とす',
      history: { enumerated: '００1２/all/bookmarks' },
      law: '同じ条件の数字',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: [] })),
    },
  ],
});

const counts = [
  [0, null, null],
  [1, null, '（ノート 1 件）'],
  [20, null, '（ノート 20 件）'],
  [20, 'next', '（ノート 20 件以上）'],
  [1, 'next', '（ノート 1 件以上）'],
  [0, 'next', null],
] as const;
oracleProperty({
  id: 'retry-count',
  owns: ['lib/search-display.ts#retryCount'],
  law: {
    statement:
      '読めるノートが1件以上見つかった条件だけを勧める。件数は、読み切れば総数、続きがあれば確かめた下限を示し、確かでなければ書かない。',
    authority: 'Issue #533、#354 Q13',
    limits: '先頭ページ0・1・20件と続き、通信・添付検索・意味検索の一時的な失敗。',
  },
  histories: counts.flatMap(([size, nextCursor, label]) =>
    (['ok', 'failed', 'attachment', 'temporary', 'notConfigured'] as const).map((status) => ({
      size,
      nextCursor,
      label,
      status,
    })),
  ),
  label: ({ size, nextCursor, status }) => [size, nextCursor, status].join('/'),
  model: ({ status, label }) => {
    if (label === null || status === 'failed') return null;
    return status === 'ok' || status === 'notConfigured' ? label : '';
  },
  driver: ({ size, nextCursor, status }, observe) => {
    try {
      const result =
        status === 'failed'
          ? null
          : {
              results: Array.from({ length: size }),
              nextCursor,
              attachmentSearch:
                status === 'attachment' ? ('failed' as const) : ('searched' as const),
              semanticReason:
                status === 'temporary' || status === 'notConfigured' ? status : undefined,
            };
      observe('表示', retryCount(result, wordsIn('Search')));
    } catch (error) {
      observe('表示', String(error));
    }
  },
  check: (_, trace, expected) => differs('表示', '件数の確かさ', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '途中の件数を総数とする',
      history: { enumerated: '20/next/ok' },
      law: '件数の確かさ',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: '（ノート 20 件）' })),
    },
    {
      name: '0件の条件を勧める',
      history: { enumerated: '0//ok' },
      law: '件数の確かさ',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: '（ノート 0 件）' })),
    },
  ],
});

const pageSizes = [null, 0, 1, 2] as const;
oracleProperty({
  id: 'first-found-page',
  owns: ['lib/search-display.ts#firstFoundPage'],
  law: {
    statement:
      '続きをたどればノートが見つかる条件は、先頭のページが0件でも見つける。見つけたら、その先は読まない。',
    authority: 'Issue #533',
    limits: '3ページまでの、0・1・2件と読み込みの失敗のすべての並び。',
  },
  histories: pageSizes.flatMap((first) => [
    [first],
    ...pageSizes.flatMap((second) => [
      [first, second],
      ...pageSizes.map((third) => [first, second, third]),
    ]),
  ]),
  label: (sizes) => sizes.map((size) => size ?? '失敗').join('/'),
  model: (sizes) => {
    const stop = sizes.findIndex((size) => size !== 0);
    const last = stop === -1 ? sizes.length - 1 : stop;
    return { size: sizes[last] ?? null, reads: last + 1 };
  },
  driver: async (sizes, observe) => {
    let reads = 0;
    try {
      const page = await firstFoundPage(async (cursor) => {
        reads += 1;
        // 終わりを越えて読み続ける誤りでも、検査が終わるようにする
        if (reads > sizes.length) throw new Error('読みすぎた');
        const at = Number(cursor ?? 0);
        const size = sizes[at] ?? null;
        if (size === null) return null;
        return {
          results: Array.from({ length: size }),
          nextCursor: at + 1 < sizes.length ? String(at + 1) : null,
        };
      });
      observe('ページ', { size: page?.results.length ?? null, reads });
    } catch (error) {
      observe('ページ', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('ページ', '見つかるページまで読む', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '先頭の0件のページであきらめる',
      history: { enumerated: '0/1' },
      law: '見つかるページまで読む',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: { size: 0, reads: 1 } })),
    },
  ],
});
