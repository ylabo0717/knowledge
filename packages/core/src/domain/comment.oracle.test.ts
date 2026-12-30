import { differs, oracleProperty, pass, violation } from '@tanstack/oracles';
import { type CommentPlace, commentPage, plainQuote, visibleQuote } from './comment.js';

const words = { exact: '旧単価', revision: 1 };
const context = { prefix: '前', suffix: '後' };
const choices = [false, true];
oracleProperty({
  id: 'visible-quote',
  owns: ['src/domain/comment.ts#visibleQuote'],
  law: {
    statement:
      '引用した版を読めない人に、選んだ文の前後や位置を返さない。取消線は選んだ文の一部として残す。',
    authority: 'GET /notes/{id}/comments の非公開版の前後の扱いと #352 Q03',
    limits: '版ごとの閲覧権限が確定した後。コメントが付いたノート自体は読める。',
  },
  histories: choices.flatMap((read) =>
    choices.flatMap((repeated) => choices.map((struck) => ({ read, repeated, struck }))),
  ),
  label: ({ read, repeated, struck }) =>
    [read ? '許可' : '非公開', repeated ? '同文' : '一つ', struck ? '取消' : '有効'].join('・'),
  model: ({ read, repeated, struck }) => ({
    ...words,
    ...(read ? context : { prefix: '', suffix: '' }),
    ...(read && repeated ? { start: 12 } : {}),
    ...(struck ? { strikes: [[0, 3]] } : {}),
  }),
  driver: ({ read, repeated, struck }, observe) => {
    let result: unknown;
    try {
      const quote = {
        ...words,
        ...context,
        ...(repeated ? { start: 12 } : {}),
        ...(struck ? { strikes: [[0, 3] as [number, number]] } : {}),
      };
      result = visibleQuote(quote, read);
    } catch (error) {
      result = { 例外: String(error) };
    }
    observe('応答', result);
  },
  check: (_, trace, expected) => differs('応答', '引用の範囲', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '読めない版の位置を返す',
      history: { enumerated: '非公開・同文・取消' },
      law: '引用の範囲',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), start: 12 } })),
    },
  ],
});

oracleProperty({
  id: 'notification-quote',
  owns: ['src/domain/comment.ts#plainQuote'],
  law: {
    statement:
      '通知の平文では取り消した単価だけを Markdown の取消線の印で囲み、選んでいない前後の文字を含めない。',
    authority: 'GitHub #352 Q03 と #370 の通知の引用',
    limits: '通知一覧やメールの長さに切る前の文を確認する。',
  },
  histories: [undefined, false, true].flatMap((first) =>
    choices.filter((second) => first !== undefined || !second).map((second) => ({ first, second })),
  ),
  label: ({ first, second }) =>
    first === undefined
      ? '旧形式'
      : [first ? '旧取消' : '旧有効', second ? '新取消' : '新有効'].join('・'),
  model: ({ first, second }) =>
    `旧${first ? '~~100円~~' : '100円'} 新${second ? '~~200円~~' : '200円'}`,
  driver: ({ first, second }, observe) => {
    const strikes: [number, number][] = [];
    if (first) strikes.push([1, 5]);
    if (second) strikes.push([7, 11]);
    let result: unknown;
    try {
      result = plainQuote({
        exact: '旧100円 新200円',
        ...context,
        revision: 1,
        ...(first === undefined ? {} : { strikes }),
      });
    } catch (error) {
      result = { 例外: String(error) };
    }
    observe('平文', result);
  },
  check: (_, trace, expected) => differs('平文', '取消の範囲', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '取り消した価格を有効とする',
      history: { enumerated: '旧取消・新有効' },
      law: '取消の範囲',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: '旧100円 新200円' })),
    },
  ],
});

/** 親: コメント、消: 削除したコメント、返・無: 直前のコメントへの返信と、削除した返信 */
const KINDS = ['親', '消', '返', '無'] as const;
type Kind = (typeof KINDS)[number];
const kindLists = (length: number): Kind[][] =>
  length === 0
    ? [[]]
    : kindLists(length - 1).flatMap((list) =>
        KINDS.filter((k) => list.length > 0 || k === '親' || k === '消').map((k) => [...list, k]),
      );
const MAX_SIZE = 4;

/** 1 件の大きさはどれも size。削除したものは 0。返信はコメントがすべて出そろってから付いたとする */
function placesOf(kinds: Kind[], size: number): CommentPlace[] {
  let parent: string | null = null;
  const all = kinds.map((kind, i): CommentPlace => {
    const top = kind === '親' || kind === '消';
    if (top) parent = `${i}`;
    const deleted = kind === '消' || kind === '無';
    return { id: `${i}`, parentId: top ? null : parent, deleted, size: deleted ? 0 : size };
  });
  return [...all.filter((p) => p.parentId === null), ...all.filter((p) => p.parentId !== null)];
}

type Listed = ReturnType<typeof commentPage>;

oracleProperty({
  id: 'comment-page',
  owns: ['src/domain/comment.ts#commentPage'],
  law: {
    statement:
      'どこから読んでも、出すべき続きのコメントを抜かさず、決めた件数と大きさまで詰めて返す。続きがあれば、最後のコメントを次の位置にする。返信から始まるページには返信先を添える。件数はどのページでも全体の数。',
    authority: 'GET /notes/{id}/comments の説明と、2026-12-30 の依頼「計測で重かった 8 件も直す」',
    limits:
      'コメントと返信を合わせて 4 件まで。1 件の大きさは 3 通り。ほかの件数は同じ形のくり返しとみなす。',
  },
  histories: [0, 1, 2, 3, 4]
    .flatMap(kindLists)
    .flatMap((kinds) =>
      [1, 2, 9].flatMap((size) => [1, 2, 3].map((limit) => ({ kinds, size, limit }))),
    ),
  label: ({ kinds, size, limit }) => `${kinds.join('')}・大きさ ${size}・${limit} 件ずつ`,
  // 書いた順（返信は直前のコメントの下）が、そのまま一覧の順になる
  model: ({ kinds }) =>
    kinds.flatMap((kind, i) => {
      const next = kinds.findIndex((k, at) => at > i && (k === '親' || k === '消'));
      const replies = kinds.slice(i + 1, next === -1 ? undefined : next);
      return kind === '親' || kind === '返' || (kind === '消' && replies.includes('返')) ? [i] : [];
    }),
  driver: ({ kinds, size, limit }, observe) => {
    const places = placesOf(kinds, size);
    for (const after of [null, ...kinds.map((_, i) => `${i}`), 'ない']) {
      let result: Listed | string;
      try {
        result = commentPage(places, { after, limit, maxSize: MAX_SIZE });
      } catch (error) {
        result = String(error);
      }
      observe('ページ', { after, result });
    }
  },
  check: ({ kinds, size, limit }, trace, shown) => {
    const sizeOf = (i: number) => (kinds[i] === '親' || kinds[i] === '返' ? size : 0);
    const isReply = (i: number) => kinds[i] === '返' || kinds[i] === '無';
    for (const { value } of trace) {
      const { after, result } = value as { after: string | null; result: Listed };
      const wrong = (law: string) => violation('ページ', JSON.stringify(value), law);
      if (after === 'ない') {
        if (result !== null) return wrong('ない位置は断る');
        continue;
      }
      if (result === null || typeof result !== 'object') return wrong('抜かさず詰める');
      const rest = shown.filter((i) => after === null || i > Number(after));
      const first = rest[0];
      const parent =
        first !== undefined && isReply(first)
          ? [kinds.findLastIndex((_, i) => i < first && !isReply(i))]
          : [];
      const ids = result.ids.map(Number);
      const page = ids.slice(parent.length);
      if (`${ids.slice(0, parent.length)}` !== `${parent}`) return wrong('返信先を添える');
      const total = (list: number[]) => [...parent, ...list].reduce((sum, i) => sum + sizeOf(i), 0);
      const fits = (list: number[]) =>
        list.length <= limit && (list.length <= 1 || total(list) <= MAX_SIZE);
      const longer = rest.slice(0, page.length + 1);
      if (
        `${page}` !== `${rest.slice(0, page.length)}` ||
        !fits(page) ||
        (page.length < rest.length && fits(longer))
      )
        return wrong('抜かさず詰める');
      const next = page.length < rest.length ? `${page.at(-1)}` : null;
      if (result.next !== next) return wrong('続きの位置');
      if (result.count !== kinds.filter((k) => k === '親' || k === '返').length)
        return wrong('全体の件数');
    }
    return pass;
  },
  calibrations: [
    {
      name: '続きがないと言う',
      history: { enumerated: '親親・大きさ 1・1 件ずつ' },
      law: '続きの位置',
      corrupt: (trace) =>
        trace.map((o) => {
          const { after, result } = o.value as { after: string | null; result: Listed };
          return { ...o, value: { after, result: result && { ...result, next: null } } };
        }),
    },
    {
      name: '返信先を添えない',
      history: { enumerated: '親返・大きさ 1・1 件ずつ' },
      law: '返信先を添える',
      corrupt: (trace) =>
        trace.map((o) => {
          const { after, result } = o.value as { after: string | null; result: Listed };
          return after === '0' ? { ...o, value: { after, result: { ...result, ids: ['1'] } } } : o;
        }),
    },
    {
      name: '件数を超えて詰める',
      history: { enumerated: '親親・大きさ 1・1 件ずつ' },
      law: '抜かさず詰める',
      corrupt: (trace) =>
        trace.map((o) => {
          const { after } = o.value as { after: string | null };
          return after === null
            ? { ...o, value: { after, result: { ids: ['0', '1'], next: null, count: 2 } } }
            : o;
        }),
    },
    {
      name: 'ページの中だけを数える',
      history: { enumerated: '親親・大きさ 1・1 件ずつ' },
      law: '全体の件数',
      corrupt: (trace) =>
        trace.map((o) => {
          const { after, result } = o.value as { after: string | null; result: Listed };
          return { ...o, value: { after, result: result && { ...result, count: 1 } } };
        }),
    },
    {
      name: 'ない位置から先頭を返す',
      history: { enumerated: '親・大きさ 1・1 件ずつ' },
      law: 'ない位置は断る',
      corrupt: (trace) =>
        trace.map((o) => {
          const { after } = o.value as { after: string | null };
          return after === 'ない'
            ? { ...o, value: { after, result: { ids: ['0'], next: null, count: 1 } } }
            : o;
        }),
    },
  ],
});
