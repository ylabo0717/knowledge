import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteDraft, SessionViewer, TokenViewer } from '../domain/note.js';
import { NOTE_RELATIONS_MAX, type NoteRelation, type RelationContent } from '../domain/relation.js';
import { OPEN_SUGGESTIONS_MAX, type Suggestion } from '../domain/suggestion.js';
import type { NoteForUpdate, NoteRepository, SuggestionRepository } from '../ports/index.js';
import {
  applySuggestion,
  closeSuggestion,
  listSuggestions,
  suggestRelation,
  withdrawSuggestion,
} from './suggestions.js';

/** ほかのノートとの関係の提案。提案の閉じ方と版の照合は、種類によらず suggestions.oracle.test.ts が確かめる */

const at = new Date('2026-12-31T10:00:00+09:00');
const NOTE = 'n-1';
const owner: SessionViewer = { kind: 'session', userId: 'u-1', role: 'member' };
const ai: TokenViewer = { kind: 'token', userId: 'u-1', tokenId: 't-1', scopes: ['notes:suggest'] };
/** これが入った本文は、変換しきれないことにする */
const COMPLEX = '複雑';

const SOURCE = { heading: '打ち消す', evidence: 'git revert を使う。' };
const TARGET = { heading: '取り消す', evidence: 'git reset で戻す。' };
const BODY = `# 打ち消す\n\n${SOURCE.evidence}`;
const OTHER_BODY = `# 取り消す\n\n${TARGET.evidence}`;
const headingsIn = (body: string) =>
  [...body.matchAll(/^# (.*)$/gm)].map(({ 1: text = '', index: offset }) => ({
    depth: 1,
    text,
    anchor: text,
    offset,
  }));

const EXCEPTION: RelationContent = {
  kind: 'exception_to',
  condition: '共有しているとき',
  source: SOURCE,
  target: { ...TARGET, noteId: '入門', revision: 3 },
};
const SUPPLEMENT: RelationContent = {
  kind: 'supplements',
  condition: null,
  source: SOURCE,
  target: { ...TARGET, noteId: '履歴', revision: 3 },
};
const suggested = (id: string, relation: RelationContent): Suggestion => ({
  id,
  noteId: NOTE,
  content: { kind: 'relation', relation },
  reason: '共有したあとは手順が違う',
  category: null,
  priority: null,
  evidence: null,
  origin: { kind: 'token', userId: 'u-1', tokenId: 't-1', tokenName: 'AI', baseVersion: 0 },
  createdAt: at,
  status: 'open',
  closedBy: null,
  closedAt: null,
  reply: null,
  appliedVersion: null,
});

/** 相手のノートの公開中の版。読めなければ null */
type Others = Record<string, { revision: number; body: string } | null>;

/** 1 つのノートの下書きとその案、相手のノートだけを持つ保存先 */
function world(body: string, relations: NoteRelation[], suggestions: Suggestion[], others: Others) {
  let count = 0;
  const rendered: string[] = [];
  const current = {
    id: NOTE,
    ownerId: 'u-1',
    coEditors: [],
    readers: [],
    visibility: 'public',
    deletedAt: null,
    title: '題',
    tags: [],
    emoji: null,
    aiGenerated: false,
    latestRevision: null,
    publishedRevision: null,
    body,
    relations,
    version: 5,
    session: null,
    updatedAt: at,
  } as unknown as NoteForUpdate & NoteDraft;
  const find = (id: string) => suggestions.find((s) => s.id === id);
  const readable = async (ids: string[]) =>
    ids.flatMap((id) => {
      const other = others[id];
      return other ? [{ id, title: `${id}の題`, ...other, headings: headingsIn(other.body) }] : [];
    });
  const notes: Pick<NoteRepository, 'findDraft' | 'update'> & Record<string, unknown> = {
    findDraft: async () => ({ ...current }),
    findSummaries: readable,
    findPublishedBodies: readable,
    update: async (_, decide) => {
      const decision = decide({ ...current });
      if (decision.kind === 'write') {
        const { applies, version } = decision.update;
        const applied = applies && find(applies.suggestionId);
        if (applied?.status !== 'open') throw new Error('開いていない案を入れた');
        Object.assign(applied, { status: 'applied', appliedVersion: version });
        const { body, relations } = decision.update;
        Object.assign(current, { body, relations, version });
      }
      return { decision, draft: { ...current } };
    },
  };
  const repository: Partial<SuggestionRepository> = {
    create: async (_, content, decide) => {
      const open = suggestions.filter(({ status }) => status === 'open');
      const same = suggestions.filter(
        (saved) => JSON.stringify(saved.content) === JSON.stringify(content),
      );
      const decided = decide(current, { same, open });
      if ('kind' in decided) return decided;
      if (content.kind !== 'relation') throw new Error('関係でない案を預けた');
      // 渡された値だけを入れる。抜けた値を suggested の既定で埋めると、渡し忘れが見えない
      const { reason, category, priority, evidence } = decided;
      const about = { reason, category, priority, evidence };
      const saved = { ...suggested(decided.id, content.relation), ...about };
      suggestions.push(saved);
      return saved;
    },
    close: async (_, id, decide) => {
      const found = find(id) ?? null;
      const decided = decide(current, found);
      if ('kind' in decided) return decided;
      return Object.assign(found as Suggestion, { status: decided.outcome });
    },
    find: async (_, id) => find(id) ?? null,
    listOpen: async () => suggestions.filter(({ status }) => status === 'open'),
    listClosed: async () => suggestions.filter(({ status }) => status !== 'open'),
  };
  const deps = {
    notes: notes as unknown as NoteRepository,
    suggestions: repository as SuggestionRepository,
    ids: { newId: () => `new-${++count}` },
    clock: { now: () => at },
    markdown: {
      render: async (text: string) => {
        rendered.push(text);
        return text.includes(COMPLEX) ? null : { headings: headingsIn(text) };
      },
      textBlocks: async () => ({ blocks: [], shown: [] }),
    } as unknown as Parameters<typeof applySuggestion>[0]['markdown'],
  };
  return { deps, current, suggestions, rendered };
}

/* ---------- 1 件の案と、いまの下書き・相手 ---------- */

/** 起点の下書き。案の根拠があるか */
const OWN = {
  ある: BODY,
  文がない: '# 打ち消す\n\n書き換えた。',
  節が変わった: BODY.replace('# 打ち消す', '# 共有したあと'),
  変換しきれない: `${BODY}\n\n${COMPLEX}`,
} as const;
/** 相手の公開中の版 */
const OTHER = {
  ある: { revision: 3, body: OTHER_BODY },
  公開し直してもある: { revision: 4, body: `前書き\n\n${OTHER_BODY}` },
  文がない: { revision: 4, body: '# 取り消す\n\n書き換えた。' },
  読めない: null,
} as const;
/** 下書きにもう付いている関係 */
const ATTACHED = ['なし', '同じ関係', '上限まで'] as const;
const ACTIONS = [
  '登録',
  '古い版で登録',
  '他人が登録',
  '一覧',
  '反映',
  '見送り',
  '取り下げ',
] as const;
interface Given {
  own: keyof typeof OWN;
  other: keyof typeof OTHER;
  attached: (typeof ATTACHED)[number];
  action: (typeof ACTIONS)[number];
}

const attachedOf = (attached: Given['attached']): NoteRelation[] =>
  attached === 'なし'
    ? []
    : attached === '同じ関係'
      ? [{ id: 'r-1', ...EXCEPTION }]
      : Array.from({ length: NOTE_RELATIONS_MAX }, (_, i) => ({
          id: `r-${i}`,
          ...EXCEPTION,
          condition: `条件 ${i}`,
        }));

/** いま付けられない理由。付けられれば null */
function problemOf({ own, other, attached }: Given): string | null {
  if (own === '変換しきれない') return 'too_complex';
  if (own !== 'ある') return 'source_evidence_not_found';
  if (other === '文がない') return 'target_evidence_not_found';
  return attached === '同じ関係' ? 'duplicate' : null;
}

function expected(given: Given) {
  const { own, other, attached, action } = given;
  const before = {
    relations: attachedOf(attached),
    body: OWN[own],
    version: 5,
    statuses: ['open'],
    saved: [] as unknown[],
  };
  const problem = problemOf(given);
  const refusal =
    attached === '上限まで'
      ? 'too_many_relations'
      : problem === 'too_complex'
        ? problem
        : problem && `refused ${problem}`;
  switch (action) {
    case '登録': {
      // 出した側が読んだ版と違えば、読み直させる
      const unread =
        own === 'ある' && other === '読めない'
          ? 'refused target_not_found'
          : own === 'ある' && other !== 'ある'
            ? 'refused target_changed'
            : null;
      const answer = attached === '上限まで' ? refusal : (unread ?? refusal);
      if (answer !== null) return { ...before, answer };
      const about = { reason: '理由', category: null, priority: null, evidence: null };
      const saved = [{ content: { kind: 'relation', relation: EXCEPTION }, ...about }];
      return { ...before, answer: 'saved', statuses: ['open', 'open'], saved };
    }
    case '古い版で登録':
      return { ...before, answer: 'conflict' };
    case '他人が登録':
      return { ...before, answer: 'not_found' };
    case '一覧':
      if (other === '読めない') return { ...before, answer: [] };
      return {
        ...before,
        answer: [
          {
            id: 's-1',
            own: false,
            state: problem === null ? 'ready' : 'needs_review',
            at: null,
            title: '入門の題',
            revision: OTHER[other].revision,
            problem,
          },
        ],
      };
    case '反映': {
      if (other === '読めない') return { ...before, answer: 'not_found' };
      if (refusal !== null) return { ...before, answer: refusal };
      const { revision } = OTHER[other];
      const target = { ...EXCEPTION.target, revision };
      return {
        body: OWN[own],
        answer: 'applied',
        relations: [{ id: 'new-1', ...EXCEPTION, target }],
        version: 6,
        statuses: ['applied'],
        saved: [],
      };
    }
    default: {
      if (other === '読めない') return { ...before, answer: 'not_found' };
      const status = action === '見送り' ? 'declined' : 'withdrawn';
      return { ...before, answer: 'closed', statuses: [status] };
    }
  }
}

oracleProperty({
  id: 'relation-suggestion',
  owns: [
    'src/usecases/suggestions.ts#suggestRelation',
    'src/usecases/suggestions.ts#listSuggestions',
    'src/usecases/suggestions.ts#applied',
    'src/usecases/suggestions.ts#withRelation',
    'src/usecases/suggestions.ts#isShown',
    'src/usecases/suggestions.ts#close',
    'src/usecases/relations.ts#reviewRelations',
    'src/usecases/relations.ts#atPublished',
  ],
  law: {
    statement:
      '関係の案は、いま付けられるものだけを預かり、反映では、いまの下書きと相手の公開中の版で確かめ直す。相手が公開し直されていても、根拠の文が残っていれば付ける。付けられなければ理由を返し、下書きも案も変えない。相手を読めない人には、案があることも伝えない。本文はいつも変えない。',
    authority: 'issue #250 の完了条件',
    limits: '1 件ずつ。根拠の探し方は relation-place.oracle.test.ts が確かめる。',
  },
  histories: (Object.keys(OWN) as Given['own'][]).flatMap((own) =>
    (Object.keys(OTHER) as Given['other'][]).flatMap((other) =>
      ATTACHED.flatMap((attached) =>
        ACTIONS.map((action): Given => ({ own, other, attached, action })),
      ),
    ),
  ),
  label: ({ own, other, attached, action }) =>
    `${action} 自分の根拠 ${own}、相手の根拠 ${other}、付いている関係 ${attached}`,
  model: expected,
  driver: async ({ own, other, attached, action }, observe) => {
    const { deps, current, suggestions } = world(
      OWN[own],
      attachedOf(attached),
      // 登録では、もうある案と重ならないものにする。重なる案は relation-suggestion-again で確かめる
      [suggested('s-1', action === '登録' ? SUPPLEMENT : EXCEPTION)],
      { 入門: OTHER[other] },
    );
    const said = (result: { kind: string; reason?: unknown }) =>
      result.kind === 'refused' ? `refused ${result.reason}` : result.kind;
    const run = async () => {
      switch (action) {
        case '登録':
          return said(await suggestRelation(deps, ai, NOTE, 5, EXCEPTION, '理由'));
        case '古い版で登録':
          return said(await suggestRelation(deps, ai, NOTE, 4, EXCEPTION, '理由'));
        case '他人が登録': {
          const stranger = { ...ai, userId: 'u-2' };
          return said(await suggestRelation(deps, stranger, NOTE, 5, EXCEPTION, '理由'));
        }
        case '反映':
          return said(await applySuggestion(deps, owner, NOTE, 's-1', 5));
        case '見送り':
          return said(
            await closeSuggestion(deps, owner, NOTE, 's-1', { outcome: 'declined', reply: null }),
          );
        case '取り下げ':
          return said(await withdrawSuggestion(deps, ai, NOTE, 's-1'));
        case '一覧': {
          const list = await listSuggestions(deps, owner, NOTE, { withClosed: true });
          return list?.suggestions.map(({ suggestion, own, state, at, relation }) => ({
            id: suggestion.id,
            own,
            state,
            at,
            title: relation?.note.title,
            revision: relation?.revision,
            problem: relation?.problem,
          }));
        }
      }
    };
    try {
      const answer = await run();
      const { body, relations, version } = current;
      observe('結果', {
        answer,
        body,
        relations,
        version,
        statuses: suggestions.map(({ status }) => status),
        saved: suggestions.slice(1).map(({ content, reason, category, priority, evidence }) => ({
          content,
          reason,
          category,
          priority,
          evidence,
        })),
      });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, model) =>
    differs('結果', '付けられる案だけを、確かめ直して付ける', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: '読めない相手の案を件数に入れる',
      history: { enumerated: '一覧 自分の根拠 ある、相手の根拠 読めない、付いている関係 なし' },
      law: '付けられる案だけを、確かめ直して付ける',
      corrupt: (trace): Observation[] =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), answer: [{ id: 's-1' }] } })),
    },
  ],
});

/* ---------- 2 件の案のうち、選んだものだけが付く ---------- */

const ROWS = { a: EXCEPTION, b: SUPPLEMENT } as const;
type Row = keyof typeof ROWS;
type Step = { row: Row; does: '反映' | '見送り' | '取り下げ' };
const STEPS = (Object.keys(ROWS) as Row[]).flatMap((row) =>
  (['反映', '見送り', '取り下げ'] as const).map((does): Step => ({ row, does })),
);
const ORDERS: Step[][] = [
  ...STEPS.map((a) => [a]),
  ...STEPS.flatMap((a) => STEPS.map((b) => [a, b])),
  ...STEPS.flatMap((a) => STEPS.flatMap((b) => STEPS.map((c) => [a, b, c]))),
];
const OUTCOME = { 反映: 'applied', 見送り: 'declined', 取り下げ: 'withdrawn' } as const;

oracleProperty({
  id: 'relation-suggestion-choice',
  owns: [
    'src/usecases/suggestions.ts#applySuggestion',
    'src/usecases/suggestions.ts#applied',
    'src/usecases/suggestions.ts#listSuggestions',
  ],
  law: {
    statement:
      '2 件の関係の案を、どの順に反映・見送り・取り下げしても、付くのは反映した案の関係だけで、それぞれ 1 回だけ。ほかの案と本文は変わらず、一覧は開いている案、閉じた案の順に、それぞれの相手を添えて返す。下書きを変換するのは、確かめる開いた案があるときだけ。',
    authority: 'issue #250 の完了条件（2 件を同時に提案し、一方だけを反映できる。二重反映）',
    limits: '3 手まで。',
  },
  histories: ORDERS,
  label: (steps) => steps.map(({ row, does }) => `${row} を${does}`).join('→'),
  model: (steps) => {
    const status: Record<Row, string> = { a: 'open', b: 'open' };
    const attached: string[] = [];
    const answers = steps.map(({ row, does }) => {
      const outcome = OUTCOME[does];
      if (status[row] !== 'open') {
        if (status[row] !== outcome) return 'already_closed';
      } else {
        status[row] = outcome;
        if (does === '反映') attached.push(ROWS[row].kind);
      }
      return does === '反映' ? 'applied' : 'closed';
    });
    const rows = Object.keys(ROWS) as Row[];
    const entry = (row: Row) => [
      row,
      // 自分のトークンの AI が出した案は、自分で決められる
      { own: false },
      status[row] === 'open' ? 'ready' : null,
      `${ROWS[row].target.noteId}の題`,
      null,
    ];
    return {
      answers,
      attached,
      body: BODY,
      version: 5 + attached.length,
      list: [
        ...rows.filter((row) => status[row] === 'open').map(entry),
        ...rows.filter((row) => status[row] !== 'open').map(entry),
      ],
      rendered: rows.some((row) => status[row] === 'open') ? 1 : 0,
    };
  },
  driver: async (steps, observe) => {
    const other = { revision: 3, body: OTHER_BODY };
    const { deps, current, rendered } = world(
      BODY,
      [],
      [suggested('a', EXCEPTION), suggested('b', SUPPLEMENT)],
      { 入門: other, 履歴: other },
    );
    try {
      const answers: string[] = [];
      for (const { row, does } of steps) {
        const { kind } =
          does === '反映'
            ? await applySuggestion(deps, owner, NOTE, row, current.version)
            : does === '見送り'
              ? await closeSuggestion(deps, owner, NOTE, row, { outcome: 'declined', reply: null })
              : await withdrawSuggestion(deps, ai, NOTE, row);
        answers.push(kind);
      }
      rendered.length = 0;
      const list = await listSuggestions(deps, owner, NOTE, { withClosed: true });
      observe('結果', {
        answers,
        attached: current.relations.map(({ kind }) => kind),
        body: current.body,
        version: current.version,
        list: list?.suggestions.map(({ suggestion, own, state, relation }) => [
          suggestion.id,
          { own },
          state,
          relation?.note.title,
          relation?.problem,
        ]),
        rendered: rendered.length,
      });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, model) =>
    differs('結果', '選んだ関係だけが 1 回付く', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: '見送った案も付く',
      history: { enumerated: 'a を反映→b を見送り' },
      law: '選んだ関係だけが 1 回付く',
      corrupt: (trace): Observation[] =>
        trace.map((o) => ({
          ...o,
          value: { ...(o.value as object), attached: ['exception_to', 'supplements'] },
        })),
    },
  ],
});

/* ---------- 同じ関係の出し直し ---------- */

const AGAIN = ['登録', '反映', '見送り', '取り下げ', '外す'] as const;
type Again = (typeof AGAIN)[number];
const AGAIN_ORDERS: Again[][] = AGAIN.flatMap((a) => [
  [a],
  ...AGAIN.flatMap((b) => [[a, b], ...AGAIN.flatMap((c) => AGAIN.map((d) => [a, b, c, d]))]),
]);

oracleProperty({
  id: 'relation-suggestion-again',
  owns: ['src/usecases/suggestions.ts#register', 'src/usecases/suggestions.ts#suggestRelation'],
  law: {
    statement:
      '同じ関係を出し直すと、開いている案か見送った案があればそれを返し、増やさない。付いていれば duplicate で断る。取り下げたあとと、反映した関係を書き手が外したあとは、新しい開いた案になる。',
    authority: 'issue #250（再送で重複しない、見送った案を自動で復活させない）と、登録の説明',
    limits: '1 つのトークンの 1 つの関係。4 手まで。',
  },
  histories: [['登録'], ...AGAIN_ORDERS.map((steps): Again[] => ['登録', ...steps])],
  label: (steps) => steps.join('→'),
  model: (steps) => {
    const rows: string[] = [];
    let attached = false;
    const answers = steps.map((step) => {
      if (step === '外す') {
        attached = false;
        return null;
      }
      if (step === '登録') {
        if (attached) return 'refused duplicate';
        const known = rows.findLast((status) => status === 'open' || status === 'declined');
        if (known !== undefined) return known;
        rows.push('open');
        return 'open';
      }
      if (rows.at(-1) !== 'open') return null;
      rows[rows.length - 1] = OUTCOME[step];
      if (step === '反映') attached = true;
      return OUTCOME[step];
    });
    return { answers, rows, attached };
  },
  driver: async (steps, observe) => {
    const { deps, current, suggestions } = world(BODY, [], [], {
      入門: { revision: 3, body: OTHER_BODY },
    });
    const step = async (does: Again) => {
      if (does === '外す') {
        Object.assign(current, { relations: [], version: current.version + 1 });
        return null;
      }
      if (does === '登録') {
        const result = await suggestRelation(deps, ai, NOTE, current.version, EXCEPTION, '理由');
        if (result.kind === 'saved') return result.suggestion.status;
        return result.kind === 'refused' ? `refused ${result.reason}` : result.kind;
      }
      const open = suggestions.find(({ status }) => status === 'open');
      if (open === undefined) return null;
      const result =
        does === '反映'
          ? await applySuggestion(deps, owner, NOTE, open.id, current.version)
          : does === '見送り'
            ? await closeSuggestion(deps, owner, NOTE, open.id, {
                outcome: 'declined',
                reply: null,
              })
            : await withdrawSuggestion(deps, ai, NOTE, open.id);
      return 'suggestion' in result ? result.suggestion.status : result.kind;
    };
    try {
      const answers: unknown[] = [];
      for (const does of steps) answers.push(await step(does));
      const rows = suggestions.map(({ status }) => status);
      observe('結果', { answers, rows, attached: current.relations.length > 0 });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, model) =>
    differs('結果', '出し直しは、決まった案を復活させない', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: '見送った案がまた開く',
      history: { enumerated: '登録→見送り→登録' },
      law: '出し直しは、決まった案を復活させない',
      corrupt: (trace): Observation[] =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), rows: ['declined', 'open'] } })),
    },
  ],
});

/* ---------- 読めない相手の案と件数の上限 ---------- */

interface Full {
  /** 開いている案のうち、相手を読めるものと読めないもの、閉じた案の数 */
  shown: number;
  hidden: number;
  closed: number;
  /** 相手を読めるかを確かめてから、ノートをロックするまでに、ほかの人が閉じた案 */
  meanwhile: '見えない案' | '見える案' | null;
}

oracleProperty({
  id: 'relation-suggestion-limit',
  owns: [
    'src/usecases/suggestion-drafting.ts#openCounter',
    'src/usecases/suggestion-drafting.ts#relationsIn',
  ],
  law: {
    statement:
      '開いている案の上限は、出す人に見える案だけで数える。相手を読めなくなった案は、見えず取り下げられないので、数えない。確かめている間に閉じられた案も数えない。',
    authority: '登録の断りの文（要らない提案を取り下げてください）',
    limits: '上限のまわりの数だけ。',
  },
  histories: [0, OPEN_SUGGESTIONS_MAX - 1, OPEN_SUGGESTIONS_MAX].flatMap((shown) =>
    [0, 1, OPEN_SUGGESTIONS_MAX].flatMap((hidden) =>
      [0, 2].flatMap((closed) =>
        ([null, '見えない案', '見える案'] as const).map(
          (meanwhile): Full => ({ shown, hidden, closed, meanwhile }),
        ),
      ),
    ),
  ),
  label: ({ shown, hidden, closed, meanwhile }) =>
    `見える ${shown}、見えない ${hidden}、閉じた ${closed}${meanwhile ? `、途中で${meanwhile}が閉じる` : ''}`,
  model: ({ shown, meanwhile }) =>
    shown - Number(meanwhile === '見える案') < OPEN_SUGGESTIONS_MAX ? 'saved' : 'too_many',
  driver: async ({ shown, hidden, closed, meanwhile }, observe) => {
    const rows = (count: number, name: string, noteId: string, over: Partial<Suggestion> = {}) =>
      Array.from({ length: count }, (_, i) => ({
        ...suggested(`${name}-${i}`, {
          ...SUPPLEMENT,
          condition: `${name} ${i}`,
          target: { ...SUPPLEMENT.target, noteId },
        }),
        ...over,
      }));
    const { deps, suggestions } = world(
      BODY,
      [],
      [
        ...rows(shown, '見える', '入門'),
        ...rows(hidden, '見えない', '非公開'),
        ...rows(closed, '閉じた', '非公開', { status: 'declined' }),
      ],
      { 入門: { revision: 3, body: OTHER_BODY } },
    );
    const { create } = deps.suggestions;
    deps.suggestions.create = (...args) => {
      const first = suggestions.find(({ id }) => id === `${meanwhile?.slice(0, -1)}-0`);
      if (first) Object.assign(first, { status: 'declined' });
      return create(...args);
    };
    try {
      const result = await suggestRelation(deps, ai, NOTE, 5, EXCEPTION, '理由');
      observe('結果', result.kind);
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, model) =>
    differs('結果', '見えない案で上限を埋めない', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: '見えない案も数える',
      history: { enumerated: `見える 0、見えない ${OPEN_SUGGESTIONS_MAX}、閉じた 0` },
      law: '見えない案で上限を埋めない',
      corrupt: (trace): Observation[] => trace.map((o) => ({ ...o, value: 'too_many' })),
    },
  ],
});
