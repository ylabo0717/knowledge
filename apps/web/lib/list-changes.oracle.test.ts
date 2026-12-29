import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { wordsIn } from '../i18n/testing';
import { sameBookOrder } from './books';
import { changedTags } from './revision-diff';
import { searchRetries } from './search-display';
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
