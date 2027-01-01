import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { PublishedRelation } from '../domain/connection.js';
import type { NoteSummary, Viewer } from '../domain/note.js';
import type { RelationKind } from '../domain/relation.js';
import { type ConnectionDeps, listConnections } from './connections.js';

/** 起点に付いている関係の状態。本文のリンクも 1 つある */
const STATES = [
  '付けた',
  '付けられた',
  // 付けられたが、起点の持ち主が外した
  '付けられて外した',
  // 起点の別の節にある
  '別の節',
  // 起点の文がなくなった
  '起点の文なし',
  // 相手の文がなくなった
  '相手の文なし',
  // 一覧に並んだあとに、相手が公開し直された
  '途中で改版',
  // 一覧に並んだあとに、相手が読めなくなった
  '途中で消えた',
] as const;
type State = (typeof STATES)[number];
interface Input {
  states: State[];
  limit: number;
  /** 起点の節 */
  heading: 'here' | undefined;
}
const sequences = (length: number): State[][] =>
  length === 0 ? [[]] : sequences(length - 1).flatMap((s) => STATES.map((next) => [...s, next]));
/** 相手の本文と照らす数の上限の境目。根拠のなくなった関係が続いたあとに、確かな関係が並ぶ */
const CHECKED = 50;
const crowded = [CHECKED - 2, CHECKED - 1, CHECKED].flatMap((lost): State[][] => [
  [...Array<State>(lost).fill('相手の文なし'), '付けた', '付けられた'],
  // 起点の文がないものは、相手の本文を読まずに外すので数えない
  ['起点の文なし', ...Array<State>(lost).fill('相手の文なし'), '付けた'],
]);
const histories: Input[] = [...[0, 1, 2, 3].map(sequences), crowded].flatMap((sets) =>
  sets.flatMap((states) =>
    [1, 2, 3].flatMap((limit) =>
      (['here', undefined] as const).map((heading) => ({ states, limit, heading })),
    ),
  ),
);

const viewer: Viewer = { kind: 'token', userId: 'u-1', tokenId: 't-1', scopes: ['notes:read'] };
const at = new Date('2026-12-01T00:00:00Z');
const summary = (id: string, revision: number) =>
  ({
    id,
    title: id,
    tags: [] as string[],
    revision,
    status: 'normal',
    updatedAt: at,
  }) as NoteSummary;
const BODY = '# ここ\n起点の文\n# べつ\n別の文\n';

/** 節を特定できないリンクの相手。ノート全体を求めたときだけ、種類のある関係と場所を分け合う */
const LINKED = ['リンク先1', 'リンク先2'].map((id) => ({
  note: summary(id, 1),
  revision: 1,
  context: null,
}));

function relationOf(
  state: State,
  i: number,
  kind: RelationKind = 'exception_to',
): PublishedRelation {
  const own =
    state === '別の節'
      ? { heading: 'other', evidence: '別の文' }
      : { heading: 'here', evidence: state === '起点の文なし' ? 'ない文' : '起点の文' };
  const other = { heading: null, evidence: state === '相手の文なし' ? 'ない文' : `文${i}` };
  const incoming = state === '付けられた' || state === '付けられて外した';
  return {
    note: summary(`相手${i}`, 2),
    revision: 2,
    direction: incoming ? 'incoming' : 'outgoing',
    hidden: state === '付けられて外した',
    relation: {
      id: `R${i}`,
      kind,
      condition: `条件${i}`,
      source: incoming ? other : own,
      target: { ...(incoming ? own : other), noteId: incoming ? '起点' : `相手${i}`, revision: 1 },
    },
  };
}

/** states の関係が付いた起点。ほかにリンクが 2 つある。suggested なら、起点の文に題で言及したノートが候補になる */
const worldOf = (
  states: readonly State[],
  { kindOf, suggested = false }: { kindOf?: (i: number) => RelationKind; suggested?: boolean } = {},
) =>
  ({
    notes: {
      findById: async () => ({
        ...summary('起点', 1),
        owner: { id: 'u-1' },
        published: true,
        visibility: 'public',
        body: suggested ? `${BODY}「候補の題」を読む。\n` : BODY,
        headings: [
          { depth: 1, text: 'ここ', anchor: 'here', offset: 0 },
          { depth: 1, text: 'べつ', anchor: 'other', offset: BODY.indexOf('# べつ') },
        ],
        readerIds: [],
        coEditorIds: [],
        deletedAt: null,
      }),
      listRelations: async () => states.map((state, i) => relationOf(state, i, kindOf?.(i))),
      listOutgoingLinks: async () => LINKED,
      listBacklinks: async () => [],
      findPublishedByTitles: async (titles: string[]) =>
        titles.includes('候補の題') ? [{ note: summary('候補の題', 2), revision: 2 }] : [],
      findSummaries: async () => [summary('起点', 1)],
      findPublishedBodies: async ([id]: string[]) => {
        const i = Number(id?.slice(2));
        if (states[i] === '途中で消えた') return [];
        return [
          { id, revision: states[i] === '途中で改版' ? 3 : 2, body: `**文**${i}`, headings: [] },
        ];
      },
    },
    search: {},
  }) as unknown as ConnectionDeps;

oracleProperty({
  id: 'typed-relations',
  owns: [
    'src/usecases/connections.ts#listConnections',
    'src/usecases/connections.ts#confirmed',
    'src/domain/connection.ts#anchorsIn',
    'src/usecases/published-places.ts#publishedPlaces',
  ],
  law: {
    statement:
      '種類のある関係は、求めた節にあり、根拠の節と文が両方のノートのいまの公開中の版にあって、相手を読めて、付けられた側の持ち主が外していないものだけを、付いた順にどちら向きも返す。リンクより先に並べ、limit の半分（切り上げ）を超える分は、求めた範囲から書いたリンクと候補のあとの空きにだけ入れる。truncated は返せるものだけで数える。相手の本文と照らすのは 50 件までで、照らさなかった関係が残れば、数えずに truncated で伝える。根拠は、付けた側と付けられた側を取り違えない。',
    authority: 'issue #247 の完了条件と、2027-01-01 に承認された設計',
    limits: '相手を読めるかの判定と並びは、接続口の共通テストで確かめる。',
  },
  histories,
  label: ({ states, limit, heading }) =>
    `${states.length > 3 ? `${states.length} 件の最後が${states.at(-1)}で最初が${states[0]}` : states.join('・') || '関係なし'}（limit ${limit}、${heading ?? 'ノート全体'}）`,
  model: ({ states, limit, heading }) => {
    let checked = 0;
    let omitted = false;
    let shown = 0;
    const valid = states.flatMap((state, i) => {
      const inFocus =
        state === '付けた' || state === '付けられた' || (state === '別の節' && !heading);
      // 読む必要があるものは、起点の節と文が合うもの。1 件多く見つかったら、そのあとは照らさない
      const compared = inFocus || !['起点の文なし', '別の節', '付けられて外した'].includes(state);
      if (compared && shown <= limit) {
        if (checked === CHECKED) omitted = true;
        else checked += 1;
      }
      if (!inFocus || omitted) return [];
      shown += 1;
      const own = { noteId: '起点', heading: state === '別の節' ? 'other' : 'here' };
      const other = { noteId: `相手${i}`, heading: null };
      const incoming = state === '付けられた';
      return [
        {
          relation: `R${i}`,
          id: `相手${i}`,
          direction: incoming ? 'incoming' : 'outgoing',
          condition: `条件${i}`,
          source: {
            ...(incoming ? other : own),
            text: incoming ? `文${i}` : own.heading === 'here' ? '起点の文' : '別の文',
          },
          target: { ...(incoming ? own : other), text: incoming ? '起点の文' : `文${i}` },
        },
      ];
    });
    const asked = heading === undefined ? LINKED.length : 0;
    const typed = valid.slice(0, Math.max(Math.ceil(limit / 2), limit - asked));
    return {
      typed,
      links: LINKED.map(({ note }) => note.id).slice(0, limit - typed.length),
      truncated: omitted || valid.length + LINKED.length > limit,
    };
  },
  driver: async ({ states, limit, heading }, observe) => {
    const deps = worldOf(states);
    try {
      const result = await listConnections(deps, viewer, {
        id: '起点',
        revision: 1,
        limit,
        heading,
      });
      if (result.kind !== 'found') return observe('結果', result);
      const place = (e: { noteId: string; heading: { anchor: string } | null; text: string }) => ({
        noteId: e.noteId,
        heading: e.heading?.anchor ?? null,
        text: e.text,
      });
      observe('結果', {
        typed: result.typedRelations.map((r) => ({
          relation: r.id,
          id: r.note.id,
          direction: r.direction,
          condition: r.condition,
          source: place(r.sourceEvidence),
          target: place(r.targetEvidence),
        })),
        links: result.relations.map(({ note }) => note.id),
        truncated: result.truncated,
      });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('結果', '確かな関係だけ', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '根拠のなくなった関係があることを truncated に表す',
      history: { enumerated: '相手の文なし（limit 2、ノート全体）' },
      law: '確かな関係だけ',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), truncated: true } })),
    },
  ],
});

/* ---------- 種類と向きで絞る ---------- */

const KINDS = ['exception_to', 'supplements'] as const;
type Declared = { kind: (typeof KINDS)[number]; state: State };
const DECLARED = KINDS.flatMap((kind) =>
  (['付けた', '付けられた'] as const).map((state): Declared => ({ kind, state })),
);
/** 種類が合っても返せないものと、節を求めると返せないもの */
const UNSURE = STATES.slice(2).map((state): Declared => ({ kind: 'exception_to', state }));
const directionOf = ({ state }: Declared) =>
  state === '付けられた' || state === '付けられて外した' ? 'incoming' : 'outgoing';
interface Filtered {
  declared: Declared[];
  kinds: RelationKind[] | undefined;
  direction: 'outgoing' | 'incoming' | undefined;
  limit: number;
  heading: 'here' | undefined;
}
const listsOf = (each: readonly Declared[], length: number): Declared[][] =>
  length === 0 ? [[]] : listsOf(each, length - 1).flatMap((s) => each.map((d) => [...s, d]));
const declaredLists = [
  ...[0, 1, 2].flatMap((length) => listsOf([...DECLARED, ...UNSURE], length)),
  ...listsOf(DECLARED, 3),
];
const wanted: Declared = { kind: 'exception_to', state: '付けられた' };
/** 求めていない関係が、相手の本文と照らす数の上限を超えて先に並ぶ */
const buried = DECLARED.slice(1).map((d) => [...Array<Declared>(CHECKED + 1).fill(d), wanted]);

oracleProperty({
  id: 'typed-relations-filter',
  owns: ['src/usecases/connections.ts#listConnections', 'src/usecases/connections.ts#confirmed'],
  law: {
    statement:
      '種類か向きを指定すると、両方に合う種類のある関係のうち、求めた節にあり、根拠が両方のノートにあって、相手を読めて、外されていないものだけを limit 件まで返し、リンクと候補は返さない。truncated は、返せる関係だけで数える。合わない関係は、相手の本文と照らす数にも入れない。',
    authority: 'issue #249 の完了条件（無関係な種類の関係で上限が埋まらない）',
    limits: '指定がないときの約束は typed-relations で確かめる。',
  },
  histories: [...declaredLists, ...buried].flatMap((declared) =>
    ([undefined, ['exception_to'], ['supplements', 'exception_to'], ['resolves']] as const).flatMap(
      (kinds) =>
        ([undefined, 'outgoing', 'incoming'] as const)
          .filter((direction) => kinds !== undefined || direction !== undefined)
          .flatMap((direction) =>
            [1, 2].flatMap((limit) =>
              (['here', undefined] as const).map(
                (heading): Filtered => ({
                  declared,
                  kinds: kinds && [...kinds],
                  direction,
                  limit,
                  heading,
                }),
              ),
            ),
          ),
    ),
  ),
  label: ({ declared, kinds, direction, limit, heading }) =>
    `${declared.length > 3 ? `${declared.length} 件の最初が` : ''}${
      declared
        .slice(0, declared.length > 3 ? 1 : 3)
        .map((d) => `${d.kind} ${d.state}`)
        .join('・') || '関係なし'
    }（${kinds?.join('か') ?? 'どの種類も'}、${direction ?? 'どちら向きも'}、limit ${limit}、${heading ?? 'ノート全体'}）`,
  model: ({ declared, kinds, direction, limit, heading }) => {
    const matching = declared.flatMap((d, i) => {
      const own = directionOf(d);
      const isSure =
        d.state === '付けた' ||
        d.state === '付けられた' ||
        (d.state === '別の節' && heading === undefined);
      return isSure &&
        (kinds === undefined || kinds.includes(d.kind)) &&
        (direction === undefined || direction === own)
        ? [{ relation: `R${i}`, kind: d.kind, direction: own }]
        : [];
    });
    return {
      typed: matching.slice(0, limit),
      links: [],
      suggestions: [],
      truncated: matching.length > limit,
    };
  },
  driver: async ({ declared, kinds, direction, limit, heading }, observe) => {
    const deps = worldOf(
      declared.map(({ state }) => state),
      { kindOf: (i) => declared[i]?.kind ?? 'resolves', suggested: true },
    );
    try {
      const result = await listConnections(deps, viewer, {
        id: '起点',
        revision: 1,
        limit,
        heading,
        relationKinds: kinds,
        direction,
      });
      if (result.kind !== 'found') return observe('結果', result);
      observe('結果', {
        typed: result.typedRelations.map((r) => ({
          relation: r.id,
          kind: r.kind,
          direction: r.direction,
        })),
        links: result.relations.map(({ note }) => note.id),
        suggestions: result.suggestions.map(({ note }) => note.id),
        truncated: result.truncated,
      });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('結果', '求めた関係だけ', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '合わない関係があることを truncated に表す',
      history: { enumerated: '関係なし（exception_to、incoming、limit 1、ノート全体）' },
      law: '求めた関係だけ',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), truncated: true } })),
    },
  ],
});
