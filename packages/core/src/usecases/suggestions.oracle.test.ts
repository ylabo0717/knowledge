import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteDraft, SessionViewer, TokenViewer, Visibility } from '../domain/note.js';
import {
  OPEN_SUGGESTIONS_MAX,
  type Suggestion,
  type SuggestionStatus,
  type TextBlock,
  type TextSuggestion,
} from '../domain/suggestion.js';
import type { NoteForUpdate, NoteRepository, SuggestionRepository } from '../ports/index.js';
import { updateNote } from './notes.js';
import {
  type ApplySuggestionResult,
  applySuggestion,
  type CloseSuggestionResult,
  closeSuggestion,
  createSuggestion,
  listSuggestions,
  type NewSuggestionInput,
  withdrawSuggestion,
} from './suggestions.js';

const at = new Date('2026-12-31T10:00:00+09:00');
/** もう預けてある案の日時 */
const earlier = new Date('2026-12-30T10:00:00+09:00');
const NOTE = 'n-1';

const session = (userId: string, role: SessionViewer['role'] = 'member'): SessionViewer => ({
  kind: 'session',
  userId,
  role,
});
const token = (userId: string, tokenId: string): TokenViewer => ({
  kind: 'token',
  userId,
  tokenId,
  scopes: ['notes:suggest'],
});
const owner = session('u-1');
const coEditor = session('u-2');
const ai = token('u-1', 't-1');

const TARGET = 'これをを使う';
const OTHER = 'ほかの段落';
const START = `# 手順\n\n${TARGET}\n\n# 補足\n\n${OTHER}\n\n\`コード\``;

/** これが入った本文は、変換しきれないことにする */
const COMPLEX = '複雑';

/** 見出し・段落・コードだけの本文の読み取り。番号と、コードは文字として扱わない（本物は packages/adapters の例で確かめる） */
function blocksOf(body: string): TextBlock[] {
  const blocks: TextBlock[] = [];
  let heading: string | null = null;
  let start = 0;
  for (const line of body.split('\n')) {
    const range = { start, end: start + line.length };
    start = range.end + 1;
    if (line.startsWith('# ')) heading = line.slice(2);
    else if (line !== '') blocks.push({ heading, range, plain: /[`#]/.test(line) ? [] : [range] });
  }
  return blocks;
}
const headingsIn = (body: string) =>
  [...body.matchAll(/^# (.*)$/gm)].map(({ 1: text = '', index: offset }) => ({
    depth: 1,
    text,
    anchor: text,
    offset,
  }));

type TextRow = Suggestion & { content: TextSuggestion };
const suggested = (over: Partial<TextRow> = {}): TextRow => ({
  id: 's-1',
  noteId: NOTE,
  content: {
    kind: 'text',
    target: { heading: '手順', paragraph: TARGET, start: 2 },
    original: 'をを',
    replacement: 'を',
  },
  reason: '重なっている',
  category: null,
  priority: null,
  evidence: null,
  origin: { kind: 'token', userId: 'u-1', tokenId: 't-1', tokenName: 'AI' },
  baseVersion: 0,
  createdAt: earlier,
  status: 'open',
  closedBy: null,
  closedAt: null,
  appliedVersion: null,
  ...over,
});

/** 割り込む所。読み取りの 1 つめが済んでから次までか、読み終えてから行をロックするまで */
type Moment = '次の読み取りの前' | 'ロックの前';

/** 1 つのノートと、その案だけを持つ保存先。約束は packages/adapters の共通テストと同じ */
function world(
  note: Partial<Pick<NoteForUpdate, 'body' | 'deletedAt' | 'session' | 'visibility'>> = {},
  suggestions: TextRow[] = [],
  renders = true,
) {
  let count = 0;
  const current = {
    ownerId: 'u-1',
    coEditors: [{ id: 'u-2' }],
    readers: [{ id: 'u-4' }],
    visibility: 'public',
    deletedAt: null,
    title: '題',
    tags: [],
    emoji: null,
    aiGenerated: false,
    body: START,
    relations: [],
    version: 5,
    session: null,
    latestRevision: null,
    publishedRevision: null,
    ...note,
  } as unknown as NoteForUpdate;
  /** 読んだあと、moment に 1 回だけ割り込むこと */
  let interruption: { moment: Moment; run: () => Promise<void> } | null = null;
  const reach = async (moment: Moment) => {
    if (interruption?.moment !== moment) return;
    const { run } = interruption;
    interruption = null;
    await run();
  };
  const locked = () => reach('ロックの前');
  /** 読んだ値は、あとの割り込みで変わらない */
  const read = async <T>(value: T) => {
    await reach('次の読み取りの前');
    return value;
  };
  const draft = () => ({ ...current, id: NOTE, updatedAt: at }) as unknown as NoteDraft;
  const find = (id: string) => suggestions.find((s) => s.id === id);
  const listed = (tokenId: string | null, open: boolean) =>
    suggestions.filter(
      (s) => (s.status === 'open') === open && (tokenId === null || s.origin.tokenId === tokenId),
    );
  const notes: Pick<NoteRepository, 'findDraft' | 'update'> = {
    findDraft: (id) => read(id === NOTE ? draft() : null),
    update: async (_, decide) => {
      await locked();
      const decision = decide({ ...current });
      if (decision.kind !== 'write') return { decision, draft: draft() };
      const { applies, body, version, history } = decision.update;
      const applied = applies && find(applies.suggestionId);
      if (applies !== undefined && applied?.status !== 'open')
        return { decision: { kind: 'conflict' }, draft: draft() };
      if (applied !== undefined) {
        Object.assign(applied, {
          status: 'applied',
          closedBy: applies?.by,
          closedAt: at,
          appliedVersion: version,
        });
      }
      Object.assign(current, { body, version });
      if (history.kind === 'autosave') current.session = { ...history.session, lastEditedAt: at };
      return { decision, draft: draft() };
    },
  };
  const repository: SuggestionRepository = {
    create: async (_, content, decide) => {
      await locked();
      const same = suggestions.filter((s) => JSON.stringify(s.content) === JSON.stringify(content));
      const open = suggestions.filter(({ status }) => status === 'open');
      const decided = decide({ ...current }, { same, open });
      if ('kind' in decided) return decided;
      const { tokenId, ...rest } = decided;
      const origin = { kind: 'token', userId: 'u-1', tokenId, tokenName: 'AI' } as const;
      const saved = suggested({ ...rest, content: content as TextSuggestion, origin });
      suggestions.push(saved);
      return { ...saved };
    },
    close: async (_, id, decide) => {
      const found = find(id);
      const decided = decide({ ...current }, found ? { ...found } : null);
      if ('kind' in decided) return decided;
      const { outcome: status, by: closedBy, at: closedAt } = decided;
      if (found?.status !== 'open') throw new Error('開いていない案を閉じた');
      return { ...Object.assign(found, { status, closedBy, closedAt }) };
    },
    find: (_, id) => {
      const found = find(id);
      return read(found ? { ...found } : null);
    },
    listOpen: async (_, tokenId) => listed(tokenId, true),
    listClosed: async (_, tokenId, limit) => listed(tokenId, false).slice(0, limit),
    removeAll: async () => {},
  };
  const deps = {
    notes: notes as NoteRepository,
    suggestions: repository,
    ids: { newId: () => `new-${++count}` },
    clock: { now: () => at },
    markdown: {
      textBlocks: async (body: string) =>
        renders && !body.includes(COMPLEX) ? blocksOf(body) : null,
      render: async (body: string) => (renders ? { headings: headingsIn(body) } : null),
    } as unknown as Parameters<typeof createSuggestion>[0]['markdown'],
  };
  return {
    deps,
    current,
    suggestions,
    interrupt: (run: () => Promise<void>, moment: Moment = 'ロックの前') => {
      interruption = { moment, run };
    },
  };
}

const input = (over: Partial<NewSuggestionInput> = {}): NewSuggestionInput => ({
  original: 'をを',
  replacement: 'を',
  reason: '重なっている',
  category: null,
  priority: null,
  evidence: null,
  ...over,
});

/* ---------- だれが何をできるか ---------- */

const PEOPLE = {
  持ち主: owner,
  共同編集者: coEditor,
  '元の共同編集者・ほかの人': session('u-3'),
  読める人: session('u-4'),
  管理者: session('u-5', 'admin'),
  出したトークン: ai,
  持ち主の別のトークン: token('u-1', 't-2'),
  共同編集者のトークン: token('u-2', 't-3'),
  共同編集者を外れた人のトークン: token('u-3', 't-4'),
  読める人のトークン: token('u-4', 't-5'),
} as const;
type Person = keyof typeof PEOPLE;
const WRITERS: Person[] = [
  '持ち主',
  '共同編集者',
  '出したトークン',
  '持ち主の別のトークン',
  '共同編集者のトークン',
];
const ACTIONS = {
  token: ['登録', '一覧', '自分の案の取り下げ', 't-1 の案の取り下げ'],
  session: ['一覧', '反映', '見送り', '別の形で直した'],
} as const;
type Action = (typeof ACTIONS)['token' | 'session'][number];
interface Access {
  who: Person;
  action: Action;
  visibility: Visibility;
  trashed: boolean;
  /** 持ち主の編集のセッションが開いている */
  editing: boolean;
}

oracleProperty({
  id: 'suggestion-access',
  owns: [
    'src/usecases/suggestions.ts#createSuggestion',
    'src/usecases/suggestions.ts#listSuggestions',
    'src/usecases/suggestions.ts#applySuggestion',
    'src/usecases/suggestions.ts#openSuggestion',
    'src/usecases/suggestions.ts#mayClose',
    'src/usecases/suggestions.ts#close',
    'src/usecases/notes.ts#writeDraft',
  ],
  law: {
    statement:
      '修正提案に触れられるのは、いま下書きを読める人（ゴミ箱に入れていないノートの持ち主と共同編集者）だけで、管理者・読める人・共同編集者を外れた人には、公開範囲によらず、あることも伝えない。トークンは自分の出した案だけを見て、取り下げられる。画面のログインはすべての案を見て決められ、ほかの人が編集していると、下書きに入れることだけができない。',
    authority: 'issue #207 の「権限・データ保護・確認」',
    limits:
      'トークンが反映と見送りを呼べないことは、契約の認証（openapi.test.ts と mcp-coverage.test.ts）で確かめる。',
  },
  histories: (Object.keys(PEOPLE) as Person[]).flatMap((who) =>
    ACTIONS[PEOPLE[who].kind].flatMap((action) =>
      (['public', 'restricted', 'private'] as const).flatMap((visibility) =>
        [false, true].flatMap((trashed) =>
          [false, true].map((editing): Access => ({ who, action, visibility, trashed, editing })),
        ),
      ),
    ),
  ),
  label: ({ who, action, visibility, trashed, editing }) =>
    `${who}が${action} ${visibility}${trashed ? ' ゴミ箱' : ''}${editing ? ' 持ち主が編集中' : ''}`,
  model: ({ who, action, trashed, editing }) => {
    const before = { s1: 'open', s2: 'open', added: 0, body: START };
    if (!WRITERS.includes(who) || trashed) {
      return { ...before, answer: action === '一覧' ? null : 'not_found' };
    }
    const all = who === '持ち主' || who === '共同編集者';
    switch (action) {
      case '登録':
        return { ...before, answer: 'saved', added: 1 };
      case '一覧':
        return {
          ...before,
          answer: all
            ? ['s-1', 's-2']
            : who === '出したトークン'
              ? ['s-1']
              : who === '持ち主の別のトークン'
                ? ['s-2']
                : [],
        };
      case '自分の案の取り下げ':
        if (who === '出したトークン') return { ...before, answer: 'closed', s1: 'withdrawn' };
        if (who === '持ち主の別のトークン') return { ...before, answer: 'closed', s2: 'withdrawn' };
        return { ...before, answer: 'not_found' };
      case 't-1 の案の取り下げ':
        return who === '出したトークン'
          ? { ...before, answer: 'closed', s1: 'withdrawn' }
          : { ...before, answer: 'not_found' };
      case '反映':
        return who === '共同編集者' && editing
          ? { ...before, answer: 'being_edited' }
          : { ...before, answer: 'applied', s1: 'applied', body: START.replace('をを', 'を') };
      case '見送り':
        return { ...before, answer: 'closed', s1: 'declined' };
      case '別の形で直した':
        return { ...before, answer: 'closed', s1: 'handled' };
    }
  },
  driver: async ({ who, action, visibility, trashed, editing }, observe) => {
    const viewer = PEOPLE[who];
    const { deps, current, suggestions } = world(
      {
        visibility,
        deletedAt: trashed ? at : null,
        session: editing ? { editorId: 'u-1', startedAt: at, lastEditedAt: at } : null,
      },
      [
        suggested(),
        suggested({
          id: 's-2',
          content: { ...suggested().content, replacement: 'に' },
          origin: { ...suggested().origin, tokenId: 't-2' },
        }),
      ],
    );
    const run = async () => {
      if (action === '一覧') {
        const list = await listSuggestions(deps, viewer, NOTE, { withClosed: true });
        return list === null ? null : list.suggestions.map(({ suggestion: { id } }) => id);
      }
      if (viewer.kind === 'token') {
        if (action === '登録') {
          return (await createSuggestion(deps, viewer, NOTE, 5, input({ replacement: 'は' }))).kind;
        }
        const mine = suggestions.find((s) => s.origin.tokenId === viewer.tokenId)?.id ?? 'ない';
        const id = action === '自分の案の取り下げ' ? mine : 's-1';
        return (await withdrawSuggestion(deps, viewer, NOTE, id)).kind;
      }
      if (action === '反映') return (await applySuggestion(deps, viewer, NOTE, 's-1', 5)).kind;
      const outcome = action === '見送り' ? 'declined' : 'handled';
      return (await closeSuggestion(deps, viewer, NOTE, 's-1', outcome)).kind;
    };
    try {
      const answer = await run();
      const [s1, s2, ...added] = suggestions;
      observe('結果', {
        s1: s1?.status,
        s2: s2?.status,
        added: added.length,
        body: current.body,
        answer,
      });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, model) =>
    differs('結果', 'できる人だけができる', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: '管理者に件数を伝える',
      history: { enumerated: '管理者が一覧 public' },
      law: 'できる人だけができる',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), answer: [] } })),
    },
  ],
});

/* ---------- 起こりうる順番 ---------- */

const EDITS = {
  ほかの段落を書く: (body: string) => body.replace(OTHER, `${OTHER}。`),
  対象の段落を書く: (body: string) => body.replace('使う', '使います'),
  対象の節を写す: (body: string) => `${body}\n\n# 手順\n\n${TARGET}`,
} as const;
const OPERATIONS = [
  '反映',
  '前の版で反映',
  '見送り',
  '別の形で直した',
  '取り下げ',
  ...(Object.keys(EDITS) as (keyof typeof EDITS)[]),
  '共同編集者が書く',
  '編集を区切る',
  'ゴミ箱に入れる',
] as const;
/** 確かめた版が、いまの版からどれだけずれているか。先の版は、読んだあとに書かれたほうを確かめていた場合 */
const APPLIES = { 反映: 0, 前の版で反映: -1, 先の版で反映: 1 } as const;
type Operation = (typeof OPERATIONS)[number] | keyof typeof APPLIES;
const isApply = (run: Operation): run is keyof typeof APPLIES => run in APPLIES;
/** during は、反映の途中の moment（省けば、行をロックする前）に割り込むこと */
interface Step {
  run: Operation;
  during?: Operation;
  moment?: Moment;
}

const single = OPERATIONS.map((run): Step => ({ run }));
const interrupted = [
  ...OPERATIONS.flatMap((during): Step[] => [
    { run: '反映', during },
    { run: '反映', during, moment: '次の読み取りの前' },
  ]),
  { run: '先の版で反映', during: 'ほかの段落を書く' } satisfies Step,
];
const steps = [...single, ...interrupted];
const orders: Step[][] = [
  ...steps.map((a) => [a]),
  ...steps.flatMap((a) => steps.map((b) => [a, b])),
  ...single.flatMap((a) => steps.flatMap((b) => single.map((c) => [a, b, c]))),
];

interface State {
  body: string;
  version: number;
  status: SuggestionStatus;
  editor: string | null;
  trashed: boolean;
}

/** 1 つの操作で、答えと残るもの。約束を、手順ではなく状態の言葉で書いたもの */
function stepOf(state: State, { run, during, moment }: Step): { state: State; answers: string[] } {
  const said = (answer: string, next = state) => ({ state: next, answers: [answer] });
  const { status, trashed } = state;
  // 反映は、もう済んでいるかを読む前には何も決めない。案と下書きを読む間の割り込みは、いつでも起こる
  const early = moment === '次の読み取りの前';
  if (run === 'ゴミ箱に入れる') return said('ok', { ...state, trashed: true });
  if (run === '編集を区切る') return said('ok', { ...state, editor: null });
  if (trashed && !early) return said('not_found');

  const closing = { 見送り: 'declined', 別の形で直した: 'handled', 取り下げ: 'withdrawn' } as const;
  if (run === '見送り' || run === '別の形で直した' || run === '取り下げ') {
    const outcome = closing[run];
    if (status === 'open') return said('closed', { ...state, status: outcome });
    return said(status === outcome ? 'closed' : 'already_closed');
  }
  if (!isApply(run)) {
    const by = run === '共同編集者が書く' ? 'u-2' : 'u-1';
    if (state.editor !== null && state.editor !== by) return said('being_edited');
    const edit = run === '共同編集者が書く' ? EDITS.ほかの段落を書く : EDITS[run];
    const body = edit(state.body);
    return said('updated', { ...state, body, version: state.version + 1, editor: by });
  }

  const settled = (now: State) =>
    now.trashed
      ? 'not_found'
      : now.status === 'open'
        ? null
        : now.status === 'applied'
          ? 'applied'
          : 'already_closed';
  const done = settled(state);
  if (done !== null && !early) return said(done);
  // 割り込みは、読んだあとに済む。そこで決まったことが勝つ
  const between = during === undefined ? { state, answers: [] } : stepOf(state, { run: during });
  const now = between.state;
  const say = (answer: string, next = now) => ({
    state: next,
    answers: [...between.answers, answer],
  });
  const lost = settled(now);
  if (lost !== null) return say(lost);
  if (now.editor === 'u-2') return say('being_edited');
  if (run !== '反映' || now.version !== state.version) return say('conflict');
  const lines = now.body.split('\n');
  const places = lines.filter((line) => line === TARGET).length;
  if (places !== 1) return say(places === 0 ? 'changed' : 'ambiguous');
  return say('applied', {
    ...now,
    body: lines.with(lines.indexOf(TARGET), 'これを使う').join('\n'),
    version: now.version + 1,
    editor: 'u-1',
    status: 'applied',
  });
}

oracleProperty({
  id: 'suggestion-order',
  owns: [
    'src/usecases/suggestions.ts#applySuggestion',
    'src/usecases/suggestions.ts#applied',
    'src/usecases/suggestions.ts#replaced',
    'src/usecases/suggestions.ts#openSuggestion',
    'src/usecases/suggestions.ts#closeSuggestion',
    'src/usecases/suggestions.ts#withdrawSuggestion',
    'src/usecases/suggestions.ts#close',
    'src/usecases/notes.ts#writeDraft',
  ],
  law: {
    statement:
      '反映・見送り・取り下げ・ほかの書き込みがどの順に起きても、反映が案と下書きを読む間や、読んでから書くまでに割り込んでも、修正提案の閉じ方は 1 つだけで、下書きに入れたと残るなら確かめた 1 か所がちょうど 1 回だけ替わり、そうでなければ下書きに入らない。同じ操作の送り直しは、変えずに成功になり、違う閉じ方は断られる。',
    authority: 'issue #207 の「下書きへの反映」と、CLAUDE.md の「書き込みの原則」',
    limits:
      '割り込みは反映の 1 回につき 1 つまで。同じ見出しと段落を写したあとで元のほうだけを直すと、残った写しは、節ごと移した段落と見分けられないので、そこを直す。行のロックと同じトランザクションで書くことは保存先の共通テストで、本物の Markdown の読み取りは packages/adapters の suggestions の例で確かめる。',
  },
  histories: orders,
  label: (list) =>
    list
      .map(({ run, during, moment }) =>
        during ? `${run}（${moment ? '読む間' : '間'}に${during}）` : run,
      )
      .join('→'),
  model: (list) => {
    let state: State = {
      body: START,
      version: 5,
      status: 'open',
      editor: null,
      trashed: false,
    };
    const answers: string[] = [];
    let appliedVersion: number | null = null;
    for (const step of list) {
      const next = stepOf(state, step);
      if (state.status !== 'applied' && next.state.status === 'applied') {
        appliedVersion = next.state.version;
      }
      state = next.state;
      answers.push(...next.answers);
    }
    const { body, version, status } = state;
    return { answers, body, version, status, appliedVersion };
  },
  driver: async (list, observe) => {
    const { deps, current, suggestions, interrupt } = world({}, [suggested()]);
    const answers: string[] = [];
    /** 応答に案と下書きがあれば、いま残っているものと同じか */
    const kindOf = (result: ApplySuggestionResult | CloseSuggestionResult): string => {
      const { kind } = result;
      if (kind === 'applied' || kind === 'closed' || kind === 'already_closed') {
        const { suggestion } = result;
        const same = JSON.stringify(suggestion) === JSON.stringify(suggestions[0]);
        if (!same) return '残っているものと違う案';
      }
      if (kind === 'applied') {
        const { body, version } = result.draft;
        if (body !== current.body || version !== current.version)
          return '残っているものと違う下書き';
      }
      return kind;
    };
    const operate = async (operation: Operation): Promise<string> => {
      const { version } = current;
      switch (operation) {
        case '反映':
        case '前の版で反映':
        case '先の版で反映':
          return kindOf(
            await applySuggestion(deps, owner, NOTE, 's-1', version + APPLIES[operation]),
          );
        case '見送り':
          return kindOf(await closeSuggestion(deps, owner, NOTE, 's-1', 'declined'));
        case '別の形で直した':
          return kindOf(await closeSuggestion(deps, coEditor, NOTE, 's-1', 'handled'));
        case '取り下げ':
          return kindOf(await withdrawSuggestion(deps, ai, NOTE, 's-1'));
        case '編集を区切る':
          current.session = null;
          return 'ok';
        case 'ゴミ箱に入れる':
          current.deletedAt = at;
          return 'ok';
        default: {
          const co = operation === '共同編集者が書く';
          const edit = co ? EDITS.ほかの段落を書く : EDITS[operation];
          const body = edit(current.body);
          return (await updateNote(deps, co ? coEditor : owner, NOTE, version, { body })).kind;
        }
      }
    };
    try {
      for (const { run, during, moment } of list) {
        if (during !== undefined) {
          interrupt(async () => {
            answers.push(await operate(during));
          }, moment);
        }
        answers.push(await operate(run));
        interrupt(async () => {});
      }
      const { body, version } = current;
      const [suggestion] = suggestions;
      observe('結果', {
        answers,
        body,
        version,
        status: suggestion?.status,
        appliedVersion: suggestion?.appliedVersion,
      });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, model) =>
    differs('結果', '閉じ方は 1 つで、入れたときだけ 1 回替わる', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: '取り下げた案が下書きに入る',
      history: { enumerated: '反映（間に取り下げ）' },
      law: '閉じ方は 1 つで、入れたときだけ 1 回替わる',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: { ...(o.value as object), body: START.replace('をを', 'を') },
        })),
    },
  ],
});

/* ---------- 下書きに入れられない案 ---------- */

/** 自動保存で送れる下書きの、JSON にしたときの大きさの上限（バイト） */
const LONGEST = 1024 * 1024 - 24 * 1024;

/** 入れる前の下書きの大きさと、入れると増える大きさ */
interface Growth {
  size: number;
  grows: number;
}
const REPLACED: Record<number, string> = { [-1]: 'b', 0: 'cb', 1: 'aab' };
const REFUSALS: Record<string, { body?: string; replacement?: string; answer: string }> = {
  ない案: { answer: 'not_found' },
  変換しきれない下書き: { body: `${START}\n\n${COMPLEX}`, answer: 'too_complex' },
  入れると変換しきれない: { replacement: COMPLEX, answer: 'too_complex' },
  入れると番号になる: { replacement: 'を#1', answer: 'replacement_not_plain' },
  // 外してすぐ、また加えた
  書く間だけ共同編集者でない: { answer: 'not_found' },
};

oracleProperty({
  id: 'suggestion-refusal',
  owns: [
    'src/usecases/suggestions.ts#applySuggestion',
    'src/usecases/suggestions.ts#applied',
    'src/usecases/suggestions.ts#openSuggestion',
  ],
  law: {
    statement:
      '下書きに入れられない案は、理由を返し、下書きも案も変えない。自動保存で送れない長さにはしないが、もともと長い下書きを長くしない案は入れられる。',
    authority: 'issue #207 の「下書きへの反映」と、下書きの部分更新（growsTooLarge）の決まり',
    limits: '段落が変わった場合とほかの人の書き込みは suggestion-order で確かめる。',
  },
  histories: [
    ...Object.keys(REFUSALS),
    ...[-1, 0, 1].flatMap((over) =>
      [-1, 0, 1].map((grows): Growth => ({ size: LONGEST + over, grows })),
    ),
  ],
  label: (why) =>
    typeof why === 'string' ? why : `${why.size} バイトの下書きが ${why.grows} 増える`,
  model: (why) => {
    if (typeof why === 'string') {
      return { answer: REFUSALS[why]?.answer, changed: false, status: 'open' };
    }
    const fits = why.size + why.grows <= LONGEST || why.grows <= 0;
    return fits
      ? { answer: 'applied', changed: true, status: 'applied' }
      : { answer: 'body_too_large', changed: false, status: 'open' };
  },
  driver: async (why, observe) => {
    const { content } = suggested();
    const refusal = typeof why === 'string' ? REFUSALS[why] : undefined;
    // ab と、改行 2 つ（JSON では 4 バイト）と、引用符 2 つで 8 バイト
    const body =
      typeof why === 'string' ? (refusal?.body ?? START) : `ab\n\n${'x'.repeat(why.size - 8)}`;
    const { deps, current, suggestions, interrupt } = world({ body }, [
      suggested({
        content:
          typeof why === 'string'
            ? { ...content, replacement: refusal?.replacement ?? content.replacement }
            : {
                kind: 'text',
                target: { heading: null, paragraph: 'ab', start: 0 },
                original: 'ab',
                replacement: REPLACED[why.grows] ?? '',
              },
      }),
    ]);
    if (why === '書く間だけ共同編集者でない') {
      const { coEditors } = current;
      interrupt(async () => {
        const { findDraft } = deps.notes;
        // 読者としては読めるノートなので、書けない答えは forbidden になる
        Object.assign(current, { coEditors: [], publishedRevision: { number: 1 } });
        deps.notes.findDraft = async (id) => {
          Object.assign(current, { coEditors });
          return findDraft(id);
        };
      });
    }
    try {
      const id = why === 'ない案' ? 's-9' : 's-1';
      const { kind } = await applySuggestion(deps, coEditor, NOTE, id, 5);
      observe('反映', {
        answer: kind,
        changed: current.body !== body,
        status: suggestions[0]?.status,
      });
    } catch (error) {
      observe('反映', String(error));
    }
  },
  check: (_, trace, model) =>
    differs('反映', '入れられなければ何も変えない', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: '自動保存で送れない長さにする',
      history: { enumerated: `${LONGEST} バイトの下書きが 1 増える` },
      law: '入れられなければ何も変えない',
      corrupt: () => [
        { checkpoint: '反映', value: { answer: 'applied', changed: true, status: 'applied' } },
      ],
    },
  ],
});

/* ---------- 預かるときの決まり ---------- */

/** 登録する文と節。どれも、いまの本文と照らして預かれるか、断る理由が決まる */
const PLACES = {
  本文に1つの文: {},
  節を選んだ文: { input: { heading: '手順' } },
  別の節を選んだ文: { input: { heading: '補足' }, answer: 'text_not_found' },
  ない節: { input: { heading: 'ない' }, answer: 'heading_not_found' },
  ない文: { input: { original: 'ない文' }, answer: 'text_not_found' },
  見出しの文: { input: { original: '補足' }, answer: 'original_not_plain' },
  コードの文: { input: { original: 'コード' }, answer: 'original_not_plain' },
  // 「をを」と違い、節を選ばなければ 2 つの段落にある
  '2 つの節にある文': { input: { original: '。' }, answer: 'text_not_unique' },
  '2 つの節にある文の節を選ぶ': { input: { original: '。', heading: '補足' } },
  番号になる文: { input: { replacement: 'を#1' }, answer: 'replacement_not_plain' },
  入れると変換しきれない文: { input: { replacement: COMPLEX }, answer: 'too_complex' },
} satisfies Record<string, { input?: Partial<NewSuggestionInput>; answer?: string }>;
type Place = keyof typeof PLACES;
const placeOf = (place: Place): { input?: Partial<NewSuggestionInput>; answer?: string } =>
  PLACES[place];
const CREATE_BODY = '# 手順\n\nこれをを使う。\n\n# 補足\n\nほかの段落。\n\n`コード`';

/** もうある案。中身が登録するものと同じか、どのトークンが出したか、どう閉じたか */
interface Existing {
  same: boolean;
  tokenId: 't-1' | 't-2';
  status: SuggestionStatus;
}
const VERSIONS = [
  'いま',
  '前',
  '読んだあとに進んだ',
  '読んだあとに読めなくなった',
  '読んだあとに進んで、消えた',
] as const;
interface Creation {
  place: Place;
  version: (typeof VERSIONS)[number];
  renders: boolean;
  existing: Existing | null;
  /** ほかに開いている案の数 */
  open: number;
}
const creation: Creation = {
  place: '本文に1つの文',
  version: 'いま',
  renders: true,
  existing: null,
  open: 0,
};
const existings = [true, false].flatMap((same) =>
  (['t-1', 't-2'] as const).flatMap((tokenId) =>
    (['open', 'applied', 'declined', 'handled', 'withdrawn'] as const).map(
      (status): Existing => ({ same, tokenId, status }),
    ),
  ),
);

oracleProperty({
  id: 'create-suggestion',
  owns: [
    'src/usecases/suggestions.ts#createSuggestion',
    'src/usecases/suggestions.ts#replaced',
    'src/usecases/suggestions.ts#parse',
  ],
  law: {
    statement:
      '修正提案を預かるのは、読んだ版がいまの下書きで、直す文が選んだ節の段落に 1 か所だけ文字としてあり、入れる文も文字のままのときだけ。同じトークンの同じ案が取り下げのほかで残っていれば、数の上限に達していても新しく作らずにそれを返す。開いている案は 1 つのノートに 100 件まで。どの場合も下書きは変えない。',
    authority: 'issue #207 の「提案の登録」',
    limits:
      '段落と文字の見分け方は suggestion-target と packages/markdown の text-blocks で確かめる。',
  },
  histories: [
    ...(Object.keys(PLACES) as Place[]).flatMap((place) =>
      VERSIONS.flatMap((version) =>
        [true, false].map((renders) => ({ ...creation, place, version, renders })),
      ),
    ),
    ...existings.flatMap((existing) =>
      [0, OPEN_SUGGESTIONS_MAX - 2, OPEN_SUGGESTIONS_MAX - 1, OPEN_SUGGESTIONS_MAX].map(
        (open): Creation => ({ ...creation, existing, open }),
      ),
    ),
  ],
  label: ({ place, version, renders, existing, open }) =>
    `${place} 版:${version}${renders ? '' : ' 変換できない'}${existing ? ` ${existing.same ? '同じ' : '別の'}案が${existing.tokenId}の${existing.status}` : ''} ほかに${open}件`,
  model: ({ place, version, renders, existing, open }) => {
    const { answer, input: given = {} } = placeOf(place);
    const refused = (kind: string) => ({ kind, id: null, added: null });
    if (version === '前') return refused('conflict');
    if (!renders) return refused('too_complex');
    if (answer !== undefined) return refused(answer);
    if (version === '読んだあとに進んだ') return refused('conflict');
    if (version !== 'いま') return refused('not_found');
    if (existing?.same && existing.tokenId === 't-1' && existing.status !== 'withdrawn') {
      return { kind: 'saved', id: 's-1', added: null };
    }
    const waiting = open + Number(existing?.status === 'open');
    if (waiting >= OPEN_SUGGESTIONS_MAX) return refused('too_many');
    const { original = 'をを', replacement = 'を', heading } = given;
    return {
      kind: 'saved',
      id: 'new-1',
      added: {
        original,
        replacement,
        target:
          heading === '補足'
            ? { heading: '補足', paragraph: 'ほかの段落。', start: 5 }
            : { heading: '手順', paragraph: 'これをを使う。', start: 2 },
        reason: '重なっている',
        category: 'typo',
        priority: 'low',
        evidence: '用語集',
        tokenId: 't-1',
        baseVersion: 5,
        createdAt: at.toISOString(),
        status: 'open',
      },
    };
  },
  driver: async ({ place, version, renders, existing, open }, observe) => {
    const same = suggested().content;
    const rows = [
      ...(existing === null
        ? []
        : [
            suggested({
              status: existing.status,
              origin: { ...suggested().origin, tokenId: existing.tokenId },
              content: {
                ...same,
                target: { ...same.target, paragraph: 'これをを使う。' },
                replacement: existing.same ? 'を' : 'に',
              },
            }),
          ]),
      ...Array.from({ length: open }, (_, i) =>
        suggested({ id: `o-${i}`, content: { ...same, replacement: `${i}` } }),
      ),
    ];
    const before = rows.length;
    const { deps, current, suggestions, interrupt } = world({ body: CREATE_BODY }, rows, renders);
    let others = 0;
    interrupt(async () => {
      if (version === '読んだあとに進んだ' || version === '読んだあとに進んで、消えた') others = 1;
      current.version += others;
      if (version === '読んだあとに進んで、消えた') deps.notes.findDraft = async () => null;
      if (version === '読んだあとに読めなくなった') current.ownerId = 'u-9';
    });
    try {
      const about = { category: 'typo', priority: 'low', evidence: '用語集' } as const;
      const result = await createSuggestion(
        deps,
        ai,
        NOTE,
        version === '前' ? 4 : 5,
        input({ ...about, ...placeOf(place).input }),
      );
      const added = suggestions.slice(before).map(({ content, origin, ...s }) => ({
        original: content.original,
        replacement: content.replacement,
        target: content.target,
        reason: s.reason,
        category: s.category,
        priority: s.priority,
        evidence: s.evidence,
        tokenId: origin.tokenId,
        baseVersion: s.baseVersion,
        createdAt: s.createdAt.toISOString(),
        status: s.status,
      }));
      observe('登録', {
        kind: result.kind,
        id: result.kind === 'saved' ? result.suggestion.id : null,
        added: added[0] ?? null,
      });
      observe('下書き', {
        body: current.body,
        version: current.version - others,
        current: result.kind === 'conflict' ? result.current.version : null,
      });
    } catch (error) {
      observe('登録', String(error));
    }
  },
  check: ({ version }, trace, model) =>
    differs('登録', '確かめた案だけを 1 回預かる', trace[0]?.value, model) ??
    differs('下書き', '下書きを変えない', trace[1]?.value, {
      body: CREATE_BODY,
      version: 5,
      // 食い違いには、読み直せるようにいまの下書きを添える
      current: model.kind !== 'conflict' ? null : version === '前' ? 5 : 6,
    }) ??
    pass,
  calibrations: [
    {
      name: '登録で下書きのバージョン番号を進める',
      history: { enumerated: '本文に1つの文 版:いま ほかに0件' },
      law: '下書きを変えない',
      corrupt: (trace) =>
        trace.map((o, i) =>
          i === 1 ? { ...o, value: { ...(o.value as object), version: 6 } } : o,
        ),
    },
  ],
});

/* ---------- 一覧 ---------- */

const LISTED_BODIES = {
  登録したまま: START,
  ほかの段落だけ変わった: START.replace(OTHER, '別の話'),
  前に節が増えた: `# はじめに\n\n${TARGET}\n\n${START}`,
  段落が変わった: START.replace(TARGET, `${TARGET}。`),
  見出しが変わった: START.replace('# 手順', '# やり方'),
  同じ節が増えた: `${START}\n\n# 手順\n\n${TARGET}`,
  文字でなくなった: START.replace(`${TARGET}\n`, `${TARGET}#1\n`),
} as const;
const READY: string[] = ['登録したまま', 'ほかの段落だけ変わった', '前に節が増えた'];
interface Listing {
  body: keyof typeof LISTED_BODIES;
  viewer: '持ち主' | '出したトークン' | '持ち主の別のトークン';
  withClosed: boolean;
  renders: boolean;
}

oracleProperty({
  id: 'list-suggestions',
  owns: ['src/usecases/suggestions.ts#listSuggestions', 'src/usecases/suggestions.ts#parse'],
  law: {
    statement:
      '一覧は、開いている案をすべてと、頼まれたときだけ閉じた案を続けて返す。開いている案には、指す所がいまの下書きに 1 つだけあれば ready、変わったか決まらないか読み取れなければ needs_review を付け、閉じた案には付けない。ready の案には、いまの下書きで直す文が始まる位置を添える。照らした下書きのバージョン番号を添える。',
    authority: 'issue #207 の「提案の一覧」',
    limits: '並べ方と件数の絞り込みは保存先の共通テストで確かめる。',
  },
  histories: (Object.keys(LISTED_BODIES) as Listing['body'][]).flatMap((body) =>
    (['持ち主', '出したトークン', '持ち主の別のトークン'] as const).flatMap((viewer) =>
      [false, true].flatMap((withClosed) =>
        [true, false].map((renders): Listing => ({ body, viewer, withClosed, renders })),
      ),
    ),
  ),
  label: ({ body, viewer, withClosed, renders }) =>
    `${body} ${viewer}${withClosed ? ' 閉じたものも' : ''}${renders ? '' : ' 変換できない'}`,
  model: ({ body, viewer, withClosed, renders }) => {
    const ready = renders && READY.includes(body);
    const open = ready
      ? { state: 'ready', at: LISTED_BODIES[body].lastIndexOf('をを') }
      : { state: 'needs_review', at: null };
    return {
      version: 5,
      suggestions: [
        { id: 's-1', tokenId: 't-1', ...open },
        { id: 's-2', tokenId: 't-2', ...open },
        ...(withClosed
          ? [
              { id: 'c-1', tokenId: 't-1', state: null, at: null },
              { id: 'c-2', tokenId: 't-2', state: null, at: null },
            ]
          : []),
      ]
        .filter(
          ({ tokenId }) =>
            viewer === '持ち主' || tokenId === (viewer === '出したトークン' ? 't-1' : 't-2'),
        )
        .map(({ id, state, at }) => ({ id, state, at, relation: null })),
    };
  },
  driver: async ({ body, viewer, withClosed, renders }, observe) => {
    const of = (tokenId: string) => ({ origin: { ...suggested().origin, tokenId } });
    const { deps } = world(
      { body: LISTED_BODIES[body] },
      [
        suggested({ id: 's-1', ...of('t-1') }),
        suggested({ id: 'c-1', status: 'applied', ...of('t-1') }),
        suggested({ id: 's-2', ...of('t-2') }),
        suggested({ id: 'c-2', status: 'declined', ...of('t-2') }),
      ],
      renders,
    );
    try {
      const list = await listSuggestions(deps, PEOPLE[viewer], NOTE, { withClosed });
      observe(
        '一覧',
        list && {
          version: list.version,
          suggestions: list.suggestions.map(({ suggestion: { id }, state, at, relation }) => ({
            id,
            state,
            at,
            relation,
          })),
        },
      );
    } catch (error) {
      observe('一覧', String(error));
    }
  },
  check: (_, trace, model) =>
    differs('一覧', '見せてよい案と、いまの状態', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: '段落が変わった案を入れられると見せる',
      history: { enumerated: '段落が変わった 出したトークン' },
      law: '見せてよい案と、いまの状態',
      corrupt: () => [
        {
          checkpoint: '一覧',
          value: {
            version: 5,
            suggestions: [{ id: 's-1', state: 'ready', at: 9, relation: null }],
          },
        },
      ],
    },
    {
      name: '登録したときの位置のまま返す',
      history: { enumerated: '前に節が増えた 出したトークン' },
      law: '見せてよい案と、いまの状態',
      corrupt: () => [
        {
          checkpoint: '一覧',
          value: {
            version: 5,
            suggestions: [{ id: 's-1', state: 'ready', at: START.indexOf('をを') }],
          },
        },
      ],
    },
  ],
});
