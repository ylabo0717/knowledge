import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteDraft, NoteSummary, Viewer } from '../domain/note.js';
import { NOTE_RELATIONS_MAX, type NoteRelation, type RelationKind } from '../domain/relation.js';
import type { NoteForUpdate, NoteRepository } from '../ports/index.js';
import type { NoteDeps } from './notes.js';
import {
  changeRelations,
  type DraftRelation,
  getDraftRelations,
  type NewRelation,
} from './relations.js';

const at = new Date('2026-12-01T00:00:00Z');
const viewers = {
  持ち主: { kind: 'session', role: 'member', userId: 'u-1' },
  AI: { kind: 'token', userId: 'u-1', tokenId: 't-1', scopes: ['notes:write'] },
  ほかの人: { kind: 'session', role: 'member', userId: 'u-2' },
} satisfies Record<string, Viewer>;

type AddOverride = Partial<{
  kind: RelationKind;
  condition: string | null;
  noteId: string;
  revision: number;
  from: string;
  to: string;
  /** undefined なら節を指さない */
  sourceHeading: string | undefined;
  targetHeading: string | undefined;
}>;
const NO_HEADINGS = { sourceHeading: undefined, targetHeading: undefined };

/** 足す関係。種類・条件・節は、変える所だけを書く */
const ADDS = {
  正しい例外: {},
  節を指さない例外: NO_HEADINGS,
  いくつかの節にある起点の文: { ...NO_HEADINGS, from: '同じ文' },
  いくつかの節にある相手の文: { ...NO_HEADINGS, to: '同じ文' },
  節を指さず起点にない文: { ...NO_HEADINGS, from: 'ない文' },
  節を指さず相手にない文: { ...NO_HEADINGS, to: 'ない文' },
  補足: { kind: 'supplements', condition: null },
  条件のない例外: { condition: null },
  自分自身: { noteId: '起点' },
  読めない相手: { noteId: '読めない' },
  ない相手: { noteId: 'ない' },
  前の版の相手: { revision: 1 },
  起点にない文: { from: 'ない文' },
  起点の別の節: { sourceHeading: 'other' },
  相手にない文: { to: 'ない文' },
  相手にない節: { targetHeading: 'gone' },
  // もう付いている関係と、根拠の文だけが違う
  付いているもの: { noteId: '相手2', kind: 'depends_on', condition: null },
} satisfies Record<string, AddOverride>;
type Add = keyof typeof ADDS;
const reasonOf: Partial<Record<Add, string>> = {
  条件のない例外: 'condition_required',
  自分自身: 'self',
  読めない相手: 'target_not_found',
  ない相手: 'target_not_found',
  前の版の相手: 'target_changed',
  起点にない文: 'source_evidence_not_found',
  起点の別の節: 'source_evidence_not_found',
  相手にない文: 'target_evidence_not_found',
  相手にない節: 'target_evidence_not_found',
  付いているもの: 'duplicate',
  いくつかの節にある起点の文: 'source_evidence_ambiguous',
  いくつかの節にある相手の文: 'target_evidence_ambiguous',
  節を指さず起点にない文: 'source_evidence_not_found',
  節を指さず相手にない文: 'target_evidence_not_found',
};

/** はじめから付いている関係。R1 は確かなもの、R2 は相手の文がなくなったもの、R3 は相手を読めなくなったもの、R4 は起点の文がなくなったもの */
const EXISTING: NoteRelation[] = [
  { id: 'R1', target: '相手2', to: '相手の文' },
  { id: 'R2', target: '相手', to: 'なくなった文' },
  { id: 'R3', target: '読めない', to: '相手の文' },
  { id: 'R4', target: '相手2', to: '相手の文', from: 'なくなった文' },
].map(({ id, target, to, from = '起点の文' }, i) => ({
  id,
  kind: i === 0 ? 'depends_on' : 'resolves',
  condition: null,
  source: { heading: 'here', evidence: from },
  target: { noteId: target, revision: 2, heading: 'there', evidence: to },
}));

interface Input {
  who: keyof typeof viewers;
  add: Add[];
  remove: string[];
  /** 送ったバージョン番号。いまの下書きと同じか、前のものか、下書きを読んだあとの保存で、いまの下書きと同じになったものか */
  version: 'いま' | '前' | '読んだあとに進んだ';
  /** 起点の本文を変換しきれるか */
  renders: boolean;
  /** はじめから付いている数。ふだんは EXISTING だけで、上限の境目では足す */
  filled: number;
}
const names = Object.keys(ADDS) as Add[];
const base: Input = {
  who: '持ち主',
  add: [],
  remove: [],
  version: 'いま',
  renders: true,
  filled: EXISTING.length,
};
const histories: Input[] = [
  ...[[], ['R1'], ['R2', 'R3'], ['ない ID']].flatMap((remove) =>
    [[], ...names.map((a) => [a]), ...names.flatMap((a) => names.map((b) => [a, b]))].flatMap(
      (add) => (['持ち主', 'AI'] as const).map((who) => ({ ...base, who, add, remove })),
    ),
  ),
  ...(['持ち主', 'AI', 'ほかの人'] as const).flatMap((who) =>
    (['いま', '前', '読んだあとに進んだ'] as const).flatMap((version) =>
      [true, false].map((renders) => ({
        ...base,
        who,
        version,
        renders,
        add: ['正しい例外' as const],
      })),
    ),
  ),
  // 関係がなければ、変換しきれない本文でも読める
  ...[true, false].map((renders) => ({ ...base, filled: 0, renders })),
  ...[NOTE_RELATIONS_MAX - 1, NOTE_RELATIONS_MAX].flatMap((filled) =>
    [[], ['R1']].map((remove) => ({ ...base, filled, remove, add: ['正しい例外' as const] })),
  ),
];

const summary = (id: string) => ({ id, title: id, revision: 2 }) as NoteSummary;
const SOURCE_BODY = '# ここ\n起点の文\n同じ文\n# べつ\nほかの段落\n同じ文\n';
const headings = [
  { depth: 1, text: 'ここ', anchor: 'here', offset: 0 },
  { depth: 1, text: 'べつ', anchor: 'other', offset: SOURCE_BODY.indexOf('# べつ') },
];
const TARGET_BODY = '# そこ\n**相手**の文\n同じ文\n# よそ\n同じ文\n';
const published = ['相手', '相手2'].map((id) => ({
  id,
  revision: 2,
  body: TARGET_BODY,
  headings: [
    { depth: 1, text: 'そこ', anchor: 'there', offset: 0 },
    { depth: 1, text: 'よそ', anchor: 'elsewhere', offset: TARGET_BODY.indexOf('# よそ') },
  ],
}));

const filler = (count: number): NoteRelation[] =>
  Array.from({ length: Math.max(0, count) }, (_, i) => ({
    ...(EXISTING[2] as NoteRelation),
    id: `F${i}`,
    condition: `条件${i}`,
  }));
const existing = ({ filled }: Input) =>
  [...EXISTING, ...filler(filled - EXISTING.length)].slice(0, filled);

function toAdd(name: Add): NewRelation {
  const {
    kind = 'exception_to',
    condition = '共有のとき',
    noteId = '相手',
    revision = 2,
    from = '起点の文',
    to = '**相手**の文',
    sourceHeading,
    targetHeading,
  }: AddOverride = { sourceHeading: 'here', targetHeading: 'there', ...ADDS[name] };
  return {
    kind,
    condition,
    source: { heading: sourceHeading, evidence: from },
    target: { noteId, revision, heading: targetHeading, evidence: to },
  };
}

/** 書き手に見せる、下書きの関係。読めない相手のものは、外せるように id だけが分かり、相手は出ない */
const shownOf = (ids: string[]) =>
  ids.map((id) => ({
    id,
    sourceFound: id !== 'R4',
    targetFound: id === 'R3' || id.startsWith('F') ? null : id !== 'R2',
  }));

function expected(input: Input) {
  const { who, add, remove, version, renders, filled } = input;
  if (who === 'ほかの人') return { kind: 'not_found', written: null };
  if (version !== 'いま') return { kind: 'conflict', written: null };
  const kept = existing(input)
    .map(({ id }) => id)
    .filter((id) => !remove.includes(id));
  if (filled - remove.filter((id) => id !== 'ない ID').length + add.length > NOTE_RELATIONS_MAX) {
    return { kind: 'too_many', written: null };
  }
  if (!renders) return { kind: 'too_complex', written: null };
  const problems = add.flatMap((name, index) => {
    // 付いている関係を同じ変更で外すなら、付け直せる
    const reason = name === '付いているもの' && remove.includes('R1') ? undefined : reasonOf[name];
    // 節を指さなくても、指したものと同じ関係になる
    const same = add.map((a): Add => (a === '節を指さない例外' ? '正しい例外' : a));
    const repeated = same.indexOf(same[index] ?? name) < index ? 'duplicate' : undefined;
    const found = reason ?? repeated;
    return found === undefined ? [] : [{ index, reason: found }];
  });
  if (problems.length > 0) return { kind: 'refused', problems, written: null };
  const all = [...kept, ...add.map((_, i) => `N${i + 1}`)];
  return {
    kind: 'updated',
    written: all,
    shown: shownOf(all),
    added: add.map((name) => {
      const { kind, condition, source, target } = toAdd(name);
      return {
        kind,
        condition,
        source: { ...source, heading: 'here' },
        target: { ...target, heading: 'there', evidence: '相手の文' },
      };
    }),
  };
}

oracleProperty({
  id: 'change-relations',
  owns: [
    'src/usecases/relations.ts#changeRelations',
    'src/usecases/relations.ts#withRelations',
    'src/usecases/relations.ts#relationCheck',
    'src/usecases/relations.ts#checked',
    'src/usecases/relations.ts#described',
    'src/usecases/relations.ts#getDraftRelations',
    'src/usecases/published-places.ts#publishedPlaces',
  ],
  law: {
    statement:
      '下書きを書ける人だけが、いまの版を見て関係を変えられる。足す関係は、読める公開中の相手の確かめた版と、いまの下書きに、根拠の節と文があり、同じ関係がまだないときだけ付く。1 つでも付けられなければ、付けられないものをすべて挙げて何も書かない。足さない関係は、根拠がなくなっていても変えない。読めない相手の関係は、外せるようにあることだけを見せ、相手は見せない。',
    authority: 'issue #247 の完了条件と、2027-01-01 に承認された設計',
    limits: '根拠の文のそろえ方は relation-place、版とセッションは notes.test.ts で確かめる。',
  },
  histories,
  label: (h) =>
    `${h.who} 足す:${h.add.join('・') || 'なし'} 外す:${h.remove.join('・') || 'なし'} 版:${h.version}${h.renders ? '' : ' 変換できない'} 数:${h.filled}`,
  model: expected,
  driver: async (input, observe) => {
    let count = 0;
    let relations = existing(input);
    let written: string[] | null = null;
    const row = {
      ownerId: 'u-1',
      visibility: 'public',
      readers: [],
      coEditors: [],
      deletedAt: null,
      title: '題',
      tags: [],
      emoji: null,
      aiGenerated: false,
      body: SOURCE_BODY,
      version: 5,
    } as const;
    const draft = () =>
      ({ ...row, id: '起点', relations, publishedRevision: null }) as unknown as NoteDraft;
    const deps = {
      ids: { newId: () => `N${++count}` },
      clock: { now: () => at },
      markdown: { render: async () => (input.renders ? { headings } : null) },
      notes: {
        findDraft: async () => ({
          ...draft(),
          version: input.version === '読んだあとに進んだ' ? 4 : 5,
        }),
        findSummaries: async (ids: string[]) =>
          published.filter(({ id }) => ids.includes(id)).map(({ id }) => summary(id)),
        findPublishedBodies: async (ids: string[]) =>
          published.filter(({ id }) => ids.includes(id)),
        update: async (_: string, decide: Parameters<NoteRepository['update']>[1]) => {
          const current = {
            ...row,
            relations,
            session: null,
            latestRevision: null,
            publishedRevision: null,
          };
          const decision = decide(current as unknown as NoteForUpdate);
          if (decision.kind === 'write') {
            relations = decision.update.relations;
            written = relations.map(({ id }) => id);
          }
          return { decision, draft: draft() };
        },
      },
    } as unknown as NoteDeps;
    const ids = (list: DraftRelation[]) =>
      list.map(({ relation: { id }, sourceFound, target }) => ({
        id,
        sourceFound,
        targetFound: target?.found ?? null,
      }));
    try {
      const viewer = viewers[input.who];
      const change = { add: input.add.map(toAdd), remove: input.remove };
      const version = input.version === '前' ? 4 : 5;
      const result = await changeRelations(deps, viewer, '起点', version, change);
      observe('結果', {
        kind: result.kind,
        written,
        ...(result.kind === 'refused' && { problems: result.problems }),
        ...(result.kind === 'updated' && {
          shown: ids(result.relations),
          added: relations
            .slice(relations.length - input.add.length)
            .map(({ id: _, ...added }) => added),
        }),
      });
      const read = await getDraftRelations(deps, viewer, '起点');
      observe('読み直し', read.kind === 'found' ? ids(read.relations) : read.kind);
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (input, trace, model) => {
    const kept = model.written ?? existing(input).map(({ id }) => id);
    const read =
      input.who === 'ほかの人'
        ? 'not_found'
        : input.renders || kept.length === 0
          ? shownOf(kept)
          : 'too_complex';
    return (
      differs('結果', '確かめた関係だけを付ける', trace[0]?.value, model) ??
      differs('読み直し', '書いたとおりに読める', trace[1]?.value, read) ??
      pass
    );
  },
  calibrations: [
    {
      name: '読めない相手に付ける',
      history: { enumerated: `持ち主 足す:読めない相手 外す:なし 版:いま 数:${EXISTING.length}` },
      law: '確かめた関係だけを付ける',
      corrupt: (trace) =>
        trace.map((o, i) => (i === 0 ? { ...o, value: { kind: 'updated', written: ['N1'] } } : o)),
    },
    {
      name: '読めない相手を見せる',
      history: { enumerated: `持ち主 足す:なし 外す:なし 版:いま 数:${EXISTING.length}` },
      law: '書いたとおりに読める',
      corrupt: (trace) =>
        trace.map((o, i) =>
          i === 1 && Array.isArray(o.value)
            ? { ...o, value: o.value.map((r) => ({ ...r, targetFound: true })) }
            : o,
        ),
    },
  ],
});
