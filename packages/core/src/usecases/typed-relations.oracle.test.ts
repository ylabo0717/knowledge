import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { PublishedRelation } from '../domain/connection.js';
import type { NoteSummary, Viewer } from '../domain/note.js';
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
  ({ id, title: id, revision, status: 'normal', updatedAt: at }) as NoteSummary;
const BODY = '# ここ\n起点の文\n# べつ\n別の文\n';

/** 節を特定できないリンクの相手。ノート全体を求めたときだけ、種類のある関係と場所を分け合う */
const LINKED = ['リンク先1', 'リンク先2'].map((id) => ({
  note: summary(id, 1),
  revision: 1,
  context: null,
}));

function relationOf(state: State, i: number): PublishedRelation {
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
      kind: 'exception_to',
      condition: `条件${i}`,
      source: incoming ? other : own,
      target: { ...(incoming ? own : other), noteId: incoming ? '起点' : `相手${i}`, revision: 1 },
    },
  };
}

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
    const deps = {
      notes: {
        findById: async () => ({
          ...summary('起点', 1),
          owner: { id: 'u-1' },
          published: true,
          visibility: 'public',
          body: BODY,
          headings: [
            { depth: 1, text: 'ここ', anchor: 'here', offset: 0 },
            { depth: 1, text: 'べつ', anchor: 'other', offset: BODY.indexOf('# べつ') },
          ],
          readerIds: [],
          coEditorIds: [],
          deletedAt: null,
        }),
        listRelations: async () => states.map(relationOf),
        listOutgoingLinks: async () => LINKED,
        listBacklinks: async () => [],
        findPublishedByTitles: async () => [],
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
    } as unknown as ConnectionDeps;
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
