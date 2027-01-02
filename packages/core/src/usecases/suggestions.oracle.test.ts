import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { Note, NoteDraft, SessionViewer, TokenViewer, Visibility } from '../domain/note.js';
import type { PeerReview } from '../domain/peer-review.js';
import {
  OPEN_READER_SUGGESTIONS_MAX,
  OPEN_SUGGESTIONS_MAX,
  type RemarkSuggestion,
  type ReviewAgent,
  type Suggestion,
  type SuggestionContent,
  type SuggestionSender,
  type SuggestionStatus,
  type TextSuggestion,
} from '../domain/suggestion.js';
import type { NoteForUpdate, NoteRepository, SuggestionRepository } from '../ports/index.js';
import { textOf } from '../verification/line-body.js';
import { updateNote } from './notes.js';
import {
  type ApplySuggestionResult,
  applySuggestion,
  type CloseSuggestionResult,
  closeSuggestion,
  countOpenTextSuggestions,
  createReaderSuggestion,
  createSuggestion,
  type ListedSuggestion,
  listReaderSuggestions,
  listSuggestions,
  type NewSuggestionInput,
  withdrawPeerSuggestion,
  withdrawReaderSuggestion,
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

const headingsIn = (body: string) =>
  [...body.matchAll(/^# (.*)$/gm)].map(({ 1: text = '', index: offset }) => ({
    depth: 1,
    text,
    anchor: text,
    offset,
  }));

const fromToken = (tokenId: string, baseVersion = 0) =>
  ({ kind: 'token', userId: 'u-1', tokenId, tokenName: 'AI', baseVersion }) as const;
const fromReader = (userId: string, revision = 1) =>
  ({ kind: 'reader', userId, displayName: '読者', disabled: false, revision }) as const;
const fromReview = (userId: string, agent: ReviewAgent = 'claude_code') =>
  ({ kind: 'review', userId, agent, baseVersion: 5 }) as const;
/** 案を出した側を見分けるもの */
function senderOf({ origin }: Suggestion): SuggestionSender {
  switch (origin.kind) {
    case 'token':
      return { kind: 'token', tokenId: origin.tokenId };
    case 'reader':
      return { kind: 'reader', userId: origin.userId };
    case 'review':
      return { kind: 'review', userId: origin.userId, agent: origin.agent };
    case 'peer':
      return { kind: 'peer', reviewId: origin.reviewId };
  }
}
/** 案を出したトークン。トークンが出していなければ null */
const tokenOf = ({ origin }: Suggestion) => (origin.kind === 'token' ? origin.tokenId : null);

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
  origin: fromToken('t-1'),
  createdAt: earlier,
  status: 'open',
  closedBy: null,
  closedAt: null,
  reply: null,
  appliedVersion: null,
  ...over,
});

/** 割り込む所。読み取りの 1 つめが済んでから次までか、読み終えてから行をロックするまで */
type Moment = '次の読み取りの前' | 'ロックの前';

/** 1 つのノートと、その案だけを持つ保存先。約束は packages/adapters の共通テストと同じ */
function world(
  note: Partial<Pick<NoteForUpdate, 'body' | 'deletedAt' | 'session' | 'visibility'>> & {
    /** 公開中の版。まだ公開していなければ省く */
    published?: { number: number; body: string };
    acceptsComments?: boolean;
  } = {},
  suggestions: Suggestion[] = [],
  renders = true,
) {
  let count = 0;
  const { published = null, acceptsComments = true, ...row } = note;
  /** 公開中の版と、受け付けているか。割り込みで変えられる */
  const shown = { published, acceptsComments };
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
    ...row,
  } as unknown as NoteForUpdate;
  const forSuggestion = () => ({
    ...current,
    publishedRevision: shown.published?.number ?? null,
    acceptsComments: shown.acceptsComments,
  });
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
  const listed = (sender: SuggestionSender | null, open: boolean) =>
    suggestions.filter(
      (s) =>
        (s.status === 'open') === open &&
        (sender === null || JSON.stringify(senderOf(s)) === JSON.stringify(sender)),
    );
  const notes: Pick<NoteRepository, 'findById' | 'findDraft' | 'update'> = {
    findById: (id) =>
      read(
        id === NOTE && shown.published !== null
          ? ({
              owner: { id: current.ownerId },
              visibility: current.visibility,
              readerIds: current.readers.map((reader) => reader.id),
              coEditorIds: current.coEditors.map((editor) => editor.id),
              deletedAt: current.deletedAt,
              revision: shown.published.number,
              body: shown.published.body,
            } as unknown as Note)
          : null,
      ),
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
    findStatuses: async (ids) => suggestions.filter(({ id }) => ids.includes(id)),
    create: async (_, content, decide) => {
      await locked();
      const same = suggestions.filter((s) => JSON.stringify(s.content) === JSON.stringify(content));
      const waiting = suggestions.filter(({ status }) => status === 'open');
      const decided = decide(forSuggestion(), { same, open: waiting });
      if ('kind' in decided) return decided;
      const { sender, ...rest } = decided;
      // 原稿の確認を頼まれた人の案は、依頼と一緒に預かる（peer-reviews.oracle.test.ts）
      if (sender.kind === 'peer') throw new Error('頼まれた人の案は、ここでは足さない');
      const origin =
        sender.kind === 'token'
          ? { ...fromToken(sender.tokenId), baseVersion: sender.baseVersion }
          : sender.kind === 'reader'
            ? { ...fromReader(sender.userId), revision: sender.revision }
            : sender;
      const open = {
        status: 'open',
        closedBy: null,
        closedAt: null,
        reply: null,
        appliedVersion: null,
      } as const;
      const saved = { ...rest, ...open, noteId: NOTE, content: content as TextSuggestion, origin };
      suggestions.push(saved);
      return { ...saved };
    },
    close: async (_, id, decide) => {
      const found = find(id);
      const decided = decide(forSuggestion(), found ? { ...found } : null);
      if ('kind' in decided) return decided;
      const { outcome: status, by: closedBy, at: closedAt, reply } = decided;
      if (found?.status !== 'open') throw new Error('開いていない案を閉じた');
      return { ...Object.assign(found, { status, closedBy, closedAt, reply }) };
    },
    find: (_, id) => {
      const found = find(id);
      return read(found ? { ...found } : null);
    },
    listOpen: async (_, sender) => listed(sender, true),
    countOpenTexts: async (_, sender) => listed(sender, true).length,
    countOpenByPeerReview: async () => new Map(),
    listClosed: async (_, sender, limit) => listed(sender, false).slice(0, limit),
    removeAll: async () => {},
  };
  const deps = {
    notes: notes as NoteRepository,
    suggestions: repository,
    ids: { newId: () => `new-${++count}` },
    clock: { now: () => at },
    markdown: {
      textBlocks: async (body: string) =>
        renders && !body.includes(COMPLEX) ? textOf(body) : null,
      render: async (body: string) => (renders ? { headings: headingsIn(body) } : null),
    } as unknown as Parameters<typeof createSuggestion>[0]['markdown'],
  };
  return {
    deps,
    current,
    shown,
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

/** 本文の修正の、指す所と替える文。ほかの案なら null */
const textOnly = ({ kind: _, ...content }: SuggestionContent) =>
  'target' in content ? content : null;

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
    'src/usecases/suggestions.ts#isOwn',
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
          origin: fromToken('t-2'),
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
        const mine = suggestions.find((s) => tokenOf(s) === viewer.tokenId)?.id ?? 'ない';
        const id = action === '自分の案の取り下げ' ? mine : 's-1';
        return (await withdrawSuggestion(deps, viewer, NOTE, id)).kind;
      }
      if (action === '反映') return (await applySuggestion(deps, viewer, NOTE, 's-1', 5)).kind;
      const outcome = action === '見送り' ? 'declined' : 'handled';
      return (await closeSuggestion(deps, viewer, NOTE, 's-1', { outcome, reply: null })).kind;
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

/* ---------- 編集画面から頼んだレビューの案 ---------- */

const REVIEWED = {
  修正: suggested().content,
  指摘: { kind: 'remark', original: 'これをを使う', replacement: null } satisfies RemarkSuggestion,
} as const;
const REVIEW_VIEWERS = {
  頼んだ人: coEditor,
  持ち主: owner,
  読める人: session('u-4'),
  頼んだ人のトークン: token('u-2', 't-1'),
} as const;
const REVIEW_ACTIONS = ['一覧', '件数', '反映', '見送り', '別の形で直した'] as const;
interface ReviewedCase {
  who: keyof typeof REVIEW_VIEWERS;
  action: (typeof REVIEW_ACTIONS)[number] | '取り下げ';
  content: keyof typeof REVIEWED;
  visibility: Visibility;
}

oracleProperty({
  id: 'suggestion-from-review',
  owns: [
    'src/usecases/suggestions.ts#listSuggestions',
    'src/usecases/suggestions.ts#applied',
    'src/usecases/suggestions.ts#isShown',
    'src/usecases/suggestions.ts#mayApply',
    'src/usecases/suggestions.ts#countOpenTextSuggestions',
  ],
  law: {
    statement:
      '編集画面から頼んだレビューの案は、頼んだ本人も、ほかの書き手も決められ、非公開のノートでも下書きに入れられる。トークンには、頼んだ人のものでも見せない。指摘は下書きに入れられず、見送るか対応済みにだけでき、いまの下書きと照らした状態を持たない。',
    authority: 'issue #503（返ってきた案を 1 件ずつ選ぶ）',
    limits: '本文の照らし方は suggestion-target と suggestion-order で確かめる。',
  },
  histories: (Object.keys(REVIEW_VIEWERS) as ReviewedCase['who'][]).flatMap((who) =>
    (REVIEW_VIEWERS[who].kind === 'token'
      ? (['一覧', '件数', '取り下げ'] as const)
      : REVIEW_ACTIONS
    ).flatMap((action) =>
      (['修正', '指摘'] as const).flatMap((content) =>
        (['public', 'private'] as const).map(
          (visibility): ReviewedCase => ({ who, action, content, visibility }),
        ),
      ),
    ),
  ),
  label: ({ who, action, content, visibility }) => `${who}が${content}を${action} ${visibility}`,
  model: ({ who, action, content }) => {
    const before = { status: 'open', body: START };
    const mine = who === '頼んだ人' || who === '持ち主';
    if (who === '頼んだ人のトークン') {
      const answer = { 一覧: [], 件数: 0 }[action as '一覧' | '件数'] ?? 'not_found';
      return { ...before, answer };
    }
    // 件数は、下書きを読めることを確かめた人だけが呼ぶ
    if (action === '件数') return { ...before, answer: 1 };
    if (!mine) return { ...before, answer: action === '一覧' ? null : 'not_found' };
    const fix = content === '修正';
    switch (action) {
      case '一覧':
        return {
          ...before,
          answer: [
            {
              id: 's-1',
              own: false,
              state: fix ? 'ready' : null,
              at: fix ? START.indexOf('をを') : null,
              relation: null,
            },
          ],
        };
      case '反映':
        return fix
          ? { status: 'applied', body: START.replace('をを', 'を'), answer: 'applied' }
          : { ...before, answer: 'original_not_plain' };
      case '見送り':
        return { ...before, status: 'declined', answer: 'closed' };
      default:
        return { ...before, status: 'handled', answer: 'closed' };
    }
  },
  driver: async ({ who, action, content, visibility }, observe) => {
    const viewer = REVIEW_VIEWERS[who];
    const { deps, current, suggestions } = world({ visibility }, [
      { ...suggested(), content: REVIEWED[content], origin: fromReview('u-2') },
    ]);
    const run = async () => {
      if (action === '一覧') {
        const list = await listSuggestions(deps, viewer, NOTE, { withClosed: true });
        return (
          list?.suggestions.map(({ suggestion: { id }, ...shown }) => ({ id, ...shown })) ?? null
        );
      }
      if (action === '件数') return countOpenTextSuggestions(deps, viewer, NOTE);
      if (viewer.kind === 'token')
        return (await withdrawSuggestion(deps, viewer, NOTE, 's-1')).kind;
      if (action === '反映') return (await applySuggestion(deps, viewer, NOTE, 's-1', 5)).kind;
      const outcome = action === '見送り' ? 'declined' : 'handled';
      return (await closeSuggestion(deps, viewer, NOTE, 's-1', { outcome, reply: null })).kind;
    };
    try {
      const answer = await run();
      observe('結果', { status: suggestions[0]?.status, body: current.body, answer });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, model) => differs('結果', '書き手だけが決める', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: '頼んだ人のトークンに見せる',
      history: { enumerated: '頼んだ人のトークンが修正を件数 public' },
      law: '書き手だけが決める',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), answer: 1 } })),
    },
  ],
});

/* ---------- 起こりうる順番 ---------- */

const EDITS = {
  ほかの段落を書く: (body: string) => body.replace(OTHER, `${OTHER}。`),
  対象の段落を書く: (body: string) => body.replace('使う', '使います'),
  対象の節を写す: (body: string) => `${body}\n\n# 手順\n\n${TARGET}`,
} as const;
const REPLY = '用語集に合わせています';
const OPERATIONS = [
  '反映',
  '前の版で反映',
  '見送り',
  '返事を書いて見送る',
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
const CLOSES = {
  見送り: { status: 'declined', reply: null },
  返事を書いて見送る: { status: 'declined', reply: REPLY },
  別の形で直した: { status: 'handled', reply: null },
  取り下げ: { status: 'withdrawn', reply: null },
} as const;
const isClose = (run: Operation): run is keyof typeof CLOSES => run in CLOSES;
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
  reply: string | null;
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

  if (isClose(run)) {
    const closing = CLOSES[run];
    if (status === 'open') return said('closed', { ...state, ...closing });
    const same = status === closing.status && state.reply === closing.reply;
    return said(same ? 'closed' : 'already_closed');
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
    'src/usecases/suggestion-drafting.ts#replaced',
    'src/usecases/suggestions.ts#openSuggestion',
    'src/usecases/suggestions.ts#closeSuggestion',
    'src/usecases/suggestions.ts#withdrawSuggestion',
    'src/usecases/suggestions.ts#close',
    'src/usecases/notes.ts#writeDraft',
  ],
  law: {
    statement:
      '反映・見送り・取り下げ・ほかの書き込みがどの順に起きても、反映が案と下書きを読む間や、読んでから書くまでに割り込んでも、修正提案の閉じ方は 1 つだけで、下書きに入れたと残るなら確かめた 1 か所がちょうど 1 回だけ替わり、そうでなければ下書きに入らない。同じ操作の送り直しは、変えずに成功になり、違う閉じ方と違う返事は断られる。',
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
      reply: null,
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
    const { body, version, status, reply } = state;
    return { answers, body, version, status, reply, appliedVersion };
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
          return kindOf(
            await closeSuggestion(deps, owner, NOTE, 's-1', { outcome: 'declined', reply: null }),
          );
        case '返事を書いて見送る':
          return kindOf(
            await closeSuggestion(deps, owner, NOTE, 's-1', { outcome: 'declined', reply: REPLY }),
          );
        case '別の形で直した':
          return kindOf(
            await closeSuggestion(deps, coEditor, NOTE, 's-1', { outcome: 'handled', reply: null }),
          );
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
        reply: suggestion?.reply,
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
  /** ほかに開いている案の数と、それを出した側 */
  open: number;
  from?: 'review' | 'reader';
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
    'src/usecases/suggestion-drafting.ts#replaced',
    'src/usecases/suggestion-drafting.ts#parse',
  ],
  law: {
    statement:
      '修正提案を預かるのは、読んだ版がいまの下書きで、直す文が選んだ節の段落に 1 か所だけ文字としてあり、入れる文も文字のままのときだけ。同じトークンの同じ案が取り下げのほかで残っていれば、数の上限に達していても新しく作らずにそれを返す。開いている案は 1 つのノートに、編集画面から頼んだレビューの案と合わせて 100 件までで、読者の案は数えない。どの場合も下書きは変えない。',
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
    ...(['review', 'reader'] as const).flatMap((from) =>
      [OPEN_SUGGESTIONS_MAX - 1, OPEN_SUGGESTIONS_MAX].map(
        (open): Creation => ({ ...creation, open, from }),
      ),
    ),
  ],
  label: ({ place, version, renders, existing, open, from }) =>
    `${place} 版:${version}${renders ? '' : ' 変換できない'}${existing ? ` ${existing.same ? '同じ' : '別の'}案が${existing.tokenId}の${existing.status}` : ''} ほかに${from ? `${from}の` : ''}${open}件`,
  model: ({ place, version, renders, existing, open, from }) => {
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
    const waiting = (from === 'reader' ? 0 : open) + Number(existing?.status === 'open');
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
        origin: fromToken('t-1', 5),
        createdAt: at.toISOString(),
        status: 'open',
      },
    };
  },
  driver: async ({ place, version, renders, existing, open, from }, observe) => {
    const origin =
      from === 'review'
        ? fromReview('u-2', 'codex')
        : from === 'reader'
          ? fromReader('u-4')
          : fromToken('t-1');
    const same = suggested().content;
    const rows = [
      ...(existing === null
        ? []
        : [
            suggested({
              status: existing.status,
              origin: fromToken(existing.tokenId),
              content: {
                ...same,
                target: { ...same.target, paragraph: 'これをを使う。' },
                replacement: existing.same ? 'を' : 'に',
              },
            }),
          ]),
      ...Array.from({ length: open }, (_, i) =>
        suggested({ id: `o-${i}`, origin, content: { ...same, replacement: `${i}` } }),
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
        ...textOnly(content),
        reason: s.reason,
        category: s.category,
        priority: s.priority,
        evidence: s.evidence,
        origin,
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
  owns: [
    'src/usecases/suggestions.ts#listSuggestions',
    'src/usecases/suggestion-drafting.ts#parse',
    'src/usecases/suggestions.ts#countOpenTextSuggestions',
    'src/usecases/suggestions.ts#listedFrom',
  ],
  law: {
    statement:
      '一覧は、開いている案をすべてと、頼まれたときだけ閉じた案を続けて返す。開いている案には、指す所がいまの下書きに 1 つだけあれば ready、変わったか決まらないか読み取れなければ needs_review を付け、閉じた案には付けない。ready の案には、いまの下書きで直す文が始まる位置を添える。照らした下書きのバージョン番号を添える。読む画面に出す件数は、変換できるかによらず、一覧の開いている案と同じ数。',
    authority: 'issue #207 の「提案の一覧」と「読む画面の件数」',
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
    const of = (tokenId: string) => ({ origin: fromToken(tokenId) });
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
    observe(
      '件数',
      await Promise.resolve(countOpenTextSuggestions(deps, PEOPLE[viewer], NOTE)).catch(String),
    );
  },
  check: ({ viewer }, trace, model) =>
    differs('一覧', '見せてよい案と、いまの状態', trace[0]?.value, model) ??
    differs('件数', '一覧と同じ件数', trace[1]?.value, viewer === '持ち主' ? 2 : 1) ??
    pass,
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
    {
      name: 'トークンに、ほかのトークンの案も数えて返す',
      history: { enumerated: `${READY[0]} 出したトークン` },
      law: '一覧と同じ件数',
      corrupt: (trace) =>
        trace.map((seen) => (seen.checkpoint === '件数' ? { ...seen, value: 2 } : seen)),
    },
  ],
});

/* ---------- 書ける人に見える案の片付け方 ---------- */

const fromPeer = (userId: string) =>
  ({
    ...({ kind: 'peer', userId, displayName: '頼まれた人', disabled: false } as const),
    ...{ reviewId: 'p-1', baseVersion: 1, byAgent: false },
  }) as const;
/** 頼んだ人から引き継いだあとで取り消され、頼まれた人としては読めなくなった依頼 */
const canceledReview = ({ userId }: SessionViewer): PeerReview => {
  const person = (id: string) => ({ id, handle: id, displayName: id, disabled: false });
  return {
    ...{ id: 'p-1', noteId: NOTE, manuscriptId: 'm-1', version: 1, message: null },
    ...{ owner: person('u-before'), reviewer: person(userId), createdAt: earlier },
    state: { kind: 'canceled', at: earlier, confirmedAt: null },
  };
};
const SENT_BY = {
  '自分（読者として）': fromReader,
  '自分（原稿の確認を頼まれて）': fromPeer,
  原稿の確認を頼んだほかの人: () => fromPeer('u-9'),
  '自分のトークン（AI）': (userId: string) => ({ ...fromToken('t-9'), userId }),
  自分が頼んだレビュー: fromReview,
  ほかの読者: () => fromReader('u-9'),
  'ほかの人のトークン（AI）': () => ({ ...fromToken('t-8'), userId: 'u-9' }),
  ほかの人が頼んだレビュー: () => fromReview('u-9'),
} as const;
type SentBy = keyof typeof SENT_BY;
/** 一覧に出た案を片付ける操作。下書きに入れるのは、いつでもできるとは限らないので数えない */
const EXITS = {
  見送る: async ({ deps }: ReturnType<typeof world>, viewer: SessionViewer) =>
    (await closeSuggestion(deps, viewer, NOTE, 's-1', { outcome: 'declined', reply: null })).kind,
  対応済みにする: async ({ deps }: ReturnType<typeof world>, viewer: SessionViewer) =>
    (await closeSuggestion(deps, viewer, NOTE, 's-1', { outcome: 'handled', reply: null })).kind,
  取り下げる: async ({ deps }: ReturnType<typeof world>, viewer: SessionViewer) =>
    (await withdrawReaderSuggestion(deps, viewer, NOTE, 's-1')).kind,
  頼まれた原稿に返した案として取り下げる: async (
    { deps }: ReturnType<typeof world>,
    viewer: SessionViewer,
  ) => {
    const found = async () => ({ note: null, review: canceledReview(viewer) }) as never;
    const withReview = { ...deps, peerReviews: { find: found } };
    return (await withdrawPeerSuggestion(withReview, viewer, 'p-1', 's-1')).kind;
  },
} as const;

oracleProperty({
  id: 'suggestion-exit',
  owns: [
    'src/usecases/suggestions.ts#withdrawReaderSuggestion',
    'src/usecases/suggestions.ts#withdrawPeerSuggestion',
    'src/usecases/suggestions.ts#closeSuggestion',
    'src/usecases/suggestions.ts#isOwn',
  ],
  law: {
    statement:
      '書ける人（持ち主と共同編集者）の一覧に出る開いている案には、だれが出したものでも、公開範囲によらず、その人ができる片付け方が 1 つ以上ある。自分が手で送った案なら取り下げ、ほかの案なら見送るか対応済みにする。',
    authority: 'issue #698 の完了条件',
    limits:
      '非公開のノートに共同編集者はいない（非公開にすると外れる）ので、その組は除く。画面にその操作が出ることは、web の own-suggestion で確かめる。',
  },
  histories: (['持ち主', '共同編集者'] as const).flatMap((who) =>
    (Object.keys(SENT_BY) as SentBy[]).flatMap((by) =>
      (['public', 'restricted', 'private'] as const)
        .filter((visibility) => who === '持ち主' || visibility !== 'private')
        .flatMap((visibility) =>
          [true, false].map((accepts) => ({ who, by, visibility, accepts })),
        ),
    ),
  ),
  label: ({ who, by, visibility, accepts }) =>
    `${by}の案を${who}が ${visibility}${accepts ? '' : ' 受け付けない'}`,
  model: ({ by }) => {
    if (by === '自分（読者として）') return { own: true, ways: ['取り下げる'] };
    if (by === '自分（原稿の確認を頼まれて）')
      return { own: true, ways: ['頼まれた原稿に返した案として取り下げる'] };
    return { own: false, ways: ['見送る', '対応済みにする'] };
  },
  driver: async ({ who, by, visibility, accepts }, observe) => {
    const viewer = PEOPLE[who];
    const fresh = () =>
      world({ visibility, acceptsComments: accepts, published: { number: 1, body: START } }, [
        suggested({ origin: SENT_BY[by](viewer.userId) }),
      ]);
    try {
      const list = await listSuggestions(fresh().deps, viewer, NOTE, { withClosed: false });
      const ways: string[] = [];
      for (const [name, run] of Object.entries(EXITS)) {
        const given = fresh();
        const answer = await run(given, viewer);
        if (answer === 'closed' && given.suggestions[0]?.status !== 'open') ways.push(name);
      }
      observe('片付け方', { own: list?.suggestions[0]?.own, ways });
    } catch (error) {
      observe('片付け方', String(error));
    }
  },
  check: (_, trace, model) => differs('片付け方', '片付けられる', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: '自分が送った案を片付けられない',
      history: { enumerated: '自分（読者として）の案を持ち主が public' },
      law: '片付けられる',
      corrupt: () => [{ checkpoint: '片付け方', value: { own: true, ways: [] } }],
    },
  ],
});

/* ---------- 読者からの修正提案 ---------- */

const READ = { exact: 'をを', prefix: '手順\nこれ', suffix: '使う' };
const reading = (over: object = {}) => ({
  ...READ,
  revision: 1,
  replacement: 'を',
  reason: null,
  ...over,
});
const readerSuggested = (id: string, userId: string, replacement: string) =>
  suggested({
    id,
    origin: fromReader(userId),
    reason: null,
    content: { ...suggested().content, replacement },
  });

const READERS = {
  持ち主: owner,
  共同編集者: coEditor,
  指定された読者: session('u-4'),
  ほかの人: session('u-3'),
  管理者: session('u-5', 'admin'),
} as const;
type Reader = keyof typeof READERS;
const READER_ACTIONS = [
  '送る',
  '送った提案を見る',
  '取り下げる',
  'ほかの読者の案を取り下げる',
  '下書きの案を見る',
  '自分の案を反映',
  '自分の案を見送る',
  'ほかの読者の案を反映',
  'ほかの読者の案を見送る',
] as const;
interface ReaderAccess {
  who: Reader;
  action: (typeof READER_ACTIONS)[number];
  visibility: Visibility;
  published: boolean;
  trashed: boolean;
  accepts: boolean;
}

oracleProperty({
  id: 'reader-suggestion-access',
  owns: [
    'src/usecases/suggestions.ts#createReaderSuggestion',
    'src/usecases/suggestions.ts#listReaderSuggestions',
    'src/usecases/suggestions.ts#withdrawReaderSuggestion',
    'src/usecases/suggestions.ts#listSuggestions',
    'src/usecases/suggestions.ts#applySuggestion',
    'src/usecases/suggestions.ts#closeSuggestion',
    'src/usecases/suggestions.ts#openSuggestion',
    'src/usecases/suggestions.ts#isReadBy',
    'src/usecases/suggestions.ts#isOwn',
    'src/usecases/suggestions.ts#mayApply',
    'src/usecases/suggestions.ts#close',
  ],
  law: {
    statement:
      '公開中の版を読める人（持ち主を除く。管理者の例外の閲覧では送れない）だけが修正提案を送れ、自分の案だけを見て、取り下げられる。受け付けをやめても、届いた案は扱える。決めるのは書き手で、自分が手で送った案は、書き手になっても自分では決められない。非公開の間は読者の案を下書きに入れず、ゴミ箱の間はどの操作もできない。',
    authority: 'issue #207 の「読者からの修正提案の権限と公開範囲」',
    limits: 'ログインのセッションだけで使えることは、契約の認証（openapi.test.ts）で確かめる。',
  },
  histories: (Object.keys(READERS) as Reader[]).flatMap((who) =>
    READER_ACTIONS.flatMap((action) =>
      (['public', 'restricted', 'private'] as const).flatMap((visibility) =>
        [true, false].flatMap((published) =>
          [false, true].flatMap((trashed) =>
            [true, false].map(
              (accepts): ReaderAccess => ({
                who,
                action,
                visibility,
                published,
                trashed,
                accepts,
              }),
            ),
          ),
        ),
      ),
    ),
  ),
  label: ({ who, action, visibility, published, trashed, accepts }) =>
    `${who}が${action} ${visibility}${published ? '' : ' 未公開'}${trashed ? ' ゴミ箱' : ''}${accepts ? '' : ' 受け付けない'}`,
  model: ({ who, action, visibility, published, trashed, accepts }) => {
    const start = { own: 'open', other: 'open', added: 0, body: START };
    const shared = {
      public: true,
      restricted: who === '指定された読者' || who === '共同編集者',
      private: false,
    }[visibility];
    const isOwner = who === '持ち主';
    const reads = !trashed && published && (isOwner || shared);
    const writes = !trashed && (isOwner || who === '共同編集者');
    const not = (answer: unknown) => ({ ...start, answer });
    const halted = visibility === 'private';
    switch (action) {
      case '送る':
        if (!reads) return not('not_found');
        if (isOwner) return not('own_note');
        return accepts ? { ...start, added: 1, answer: 'saved' } : not('closed');
      case '送った提案を見る':
        return not(reads ? ['own'] : null);
      case '取り下げる':
        // 公開したことのない自分のノートに、送った案はありえないが、消し残しを作らないよう取り下げられる
        return !trashed && (isOwner || (published && shared))
          ? { ...start, own: 'withdrawn', answer: 'closed' }
          : not('not_found');
      case 'ほかの読者の案を取り下げる':
        return not('not_found');
      case '下書きの案を見る': {
        const state = halted ? 'needs_review' : 'ready';
        return not(
          writes
            ? [
                { id: 'own', own: true, state },
                { id: 'other', own: false, state },
              ]
            : null,
        );
      }
      case '自分の案を反映':
      case '自分の案を見送る':
        return not(writes ? 'own_suggestion' : 'not_found');
      case 'ほかの読者の案を反映':
        if (!writes) return not('not_found');
        return halted
          ? not('private_note')
          : { ...start, other: 'applied', body: START.replace('をを', 'の'), answer: 'applied' };
      case 'ほかの読者の案を見送る':
        return writes ? { ...start, other: 'declined', answer: 'closed' } : not('not_found');
    }
  },
  driver: async ({ who, action, visibility, published, trashed, accepts }, observe) => {
    const viewer = READERS[who];
    const { deps, current, suggestions } = world(
      {
        visibility,
        deletedAt: trashed ? at : null,
        acceptsComments: accepts,
        ...(published && { published: { number: 1, body: START } }),
      },
      [readerSuggested('own', viewer.userId, 'は'), readerSuggested('other', 'u-9', 'の')],
    );
    const run = async () => {
      switch (action) {
        case '送る':
          return (await createReaderSuggestion(deps, viewer, NOTE, reading())).kind;
        case '送った提案を見る': {
          const list = await listReaderSuggestions(deps, viewer, NOTE);
          return list === null ? null : list.map(({ id }) => id);
        }
        case '取り下げる':
          return (await withdrawReaderSuggestion(deps, viewer, NOTE, 'own')).kind;
        case 'ほかの読者の案を取り下げる':
          return (await withdrawReaderSuggestion(deps, viewer, NOTE, 'other')).kind;
        case '下書きの案を見る': {
          const list = await listSuggestions(deps, viewer, NOTE, { withClosed: false });
          const shown = ({ suggestion: { id }, own, state }: ListedSuggestion) => ({
            id,
            own,
            state,
          });
          return list?.suggestions.map(shown) ?? null;
        }
        case '自分の案を反映':
          return (await applySuggestion(deps, viewer, NOTE, 'own', 5)).kind;
        case '自分の案を見送る':
          return (
            await closeSuggestion(deps, viewer, NOTE, 'own', { outcome: 'declined', reply: null })
          ).kind;
        case 'ほかの読者の案を反映':
          return (await applySuggestion(deps, viewer, NOTE, 'other', 5)).kind;
        case 'ほかの読者の案を見送る':
          return (
            await closeSuggestion(deps, viewer, NOTE, 'other', { outcome: 'declined', reply: null })
          ).kind;
      }
    };
    try {
      const answer = await run();
      const [own, other, ...added] = suggestions;
      observe('結果', {
        own: own?.status,
        other: other?.status,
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
      name: '共同編集者が自分の案を下書きに入れる',
      history: { enumerated: '共同編集者が自分の案を反映 public' },
      law: 'できる人だけができる',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), answer: 'applied' } })),
    },
  ],
});

/** 送る間に起きること */
const MEANWHILE = {
  何も起きない: null,
  公開し直した: 'revision_changed',
  読めなくなった: 'not_found',
  ノートを引き継いだ: 'own_note',
  受け付けなくなった: 'closed',
  非公開になった: 'not_found',
  ゴミ箱に入った: 'not_found',
} as const;
type Meanwhile = keyof typeof MEANWHILE;
interface Selection {
  input: object;
  answer?: string;
  /** 預かる案の、直す所。なければ TARGET の中の「をを」 */
  place?: { target: TextSuggestion['target']; original: string };
}
const SELECTIONS = {
  '1 か所の文': { input: {} },
  空白のあとの文: {
    input: { exact: 'をあ', prefix: 'の段落。\n間 ', suffix: 'けた。' },
    place: { target: { heading: '補足', paragraph: '間 をあけた。', start: 2 }, original: 'をあ' },
  },
  前に読んだ版の文: { input: { revision: 2 }, answer: 'revision_changed' },
  見出しの文: {
    input: { exact: '補足', prefix: '使う\n', suffix: '\nほ' },
    answer: 'original_not_plain',
  },
  どれか分からない文: {
    input: { exact: '段落', prefix: 'の', suffix: '。' },
    answer: 'text_not_unique',
  },
  番号になる文: { input: { replacement: 'を#1' }, answer: 'replacement_not_plain' },
  入れると変換しきれない文: { input: { replacement: COMPLEX }, answer: 'too_complex' },
} satisfies Record<string, Selection>;
interface Sending {
  selection: keyof typeof SELECTIONS;
  meanwhile: Meanwhile;
  renders: boolean;
  /** もうある同じ案。mine は自分が手で送ったもの、token は自分のトークンの AI が出したもの */
  existing: { from: 'mine' | 'other' | 'token'; status: SuggestionStatus } | null;
  /** ほかに開いている案の数 */
  open: { mine: number; others: number; tokens: number };
}
const sending: Sending = {
  selection: '1 か所の文',
  meanwhile: '何も起きない',
  renders: true,
  existing: null,
  open: { mine: 0, others: 0, tokens: 0 },
};
/** 読者 u-4 が読んだ、公開中の本文。下書きは別の段落が書きかけ */
const PUBLISHED = `${START}\n\nこの段落。\n\nその段落。\n\n間 をあけた。`;
const DRAFT = START.replace(OTHER, '書きかけ');
const MINE = OPEN_READER_SUGGESTIONS_MAX;
const ALL = OPEN_SUGGESTIONS_MAX;

oracleProperty({
  id: 'create-reader-suggestion',
  owns: [
    'src/usecases/suggestions.ts#createReaderSuggestion',
    'src/usecases/suggestions.ts#save',
    'src/domain/suggestion.ts#isSameSender',
  ],
  law: {
    statement:
      '読者の修正提案は、読んだ版がいまも公開中で、選んだ文が 1 か所に決まるときだけ預かる。送る間に版・公開範囲・持ち主・受け付けが変わったら、いまの状態で断る。同じ人の同じ案が取り下げのほかで残っていれば、受け付けをやめていても、数の上限でも、それを返す。開いている案は 1 人 10 件、読者の合計で 100 件までで、AI の案とは別に数える。どの場合も下書きは変えない。',
    authority: 'issue #207 の「読者」と「原稿の照合と競合時の扱い」',
    limits: '選んだ文の位置の決め方は suggestion-read-text で確かめる。',
  },
  histories: [
    ...(Object.keys(SELECTIONS) as Sending['selection'][]).flatMap((selection) =>
      (Object.keys(MEANWHILE) as Meanwhile[]).flatMap((meanwhile) =>
        [true, false].map((renders): Sending => ({ ...sending, selection, meanwhile, renders })),
      ),
    ),
    ...(['mine', 'other', 'token'] as const).flatMap((from) =>
      (['open', 'applied', 'declined', 'handled', 'withdrawn'] as const).flatMap((status) =>
        (['何も起きない', '受け付けなくなった', '読めなくなった'] as const).flatMap((meanwhile) =>
          [sending.open, { mine: MINE, others: ALL, tokens: 0 }].map(
            (open): Sending => ({ ...sending, meanwhile, existing: { from, status }, open }),
          ),
        ),
      ),
    ),
    ...[MINE - 1, MINE].flatMap((mine) =>
      [0, ALL - MINE, ALL - MINE + 1].flatMap((others) =>
        [0, ALL].map((tokens): Sending => ({ ...sending, open: { mine, others, tokens } })),
      ),
    ),
  ],
  label: ({ selection, meanwhile, renders, existing, open }) =>
    `${selection} ${meanwhile}${renders ? '' : ' 変換できない'}${existing ? ` 同じ案が${existing.from}の${existing.status}` : ''} ほかに${open.mine}・${open.others}・${open.tokens}件`,
  model: ({ selection, meanwhile, renders, existing, open }) => {
    const { answer, place }: Selection = SELECTIONS[selection];
    /** revision は、版が変わって断るときの、いま公開中の版 */
    const refused = (kind: string, revision: number | null = null) => ({
      kind,
      id: null,
      added: null,
      revision,
    });
    if (selection === '前に読んだ版の文') return refused('revision_changed', 1);
    if (!renders) return refused('too_complex');
    if (answer !== undefined) return refused(answer);
    const changed = MEANWHILE[meanwhile];
    if (changed === 'revision_changed') return refused(changed, 2);
    if (changed !== null && changed !== 'closed') return refused(changed);
    if (existing?.from === 'mine' && existing.status !== 'withdrawn') {
      return { kind: 'saved', id: 's-1', added: null, revision: null };
    }
    if (changed === 'closed') return refused('closed');
    const waiting = (from: string) => Number(existing?.status === 'open' && existing.from === from);
    const mine = open.mine + waiting('mine');
    if (mine >= 10 || mine + open.others + waiting('other') >= 100) return refused('too_many');
    return {
      kind: 'saved',
      id: 'new-1',
      added: {
        content: {
          kind: 'text',
          ...(place ?? {
            target: { heading: '手順', paragraph: TARGET, start: 2 },
            original: 'をを',
          }),
          replacement: 'を',
        },
        reason: null,
        category: null,
        priority: null,
        evidence: null,
        origin: fromReader('u-4'),
        createdAt: at.toISOString(),
        status: 'open',
      },
      revision: null,
    };
  },
  driver: async ({ selection, meanwhile, renders, existing, open }, observe) => {
    const senders = {
      mine: fromReader('u-4'),
      other: fromReader('u-9'),
      token: fromToken('t-5'),
    };
    const many = (prefix: string, length: number, origin: Suggestion['origin']) =>
      Array.from({ length }, (_, i) =>
        suggested({
          id: `${prefix}-${i}`,
          origin,
          content: { ...suggested().content, replacement: `${prefix}${i}` },
        }),
      );
    const rows = [
      ...(existing ? [suggested({ status: existing.status, origin: senders[existing.from] })] : []),
      ...many('m', open.mine, senders.mine),
      ...many('o', open.others, senders.other),
      ...many('t', open.tokens, senders.token),
      ...many('r', open.tokens, fromReview('u-1')),
    ];
    const before = rows.length;
    const { deps, current, shown, suggestions, interrupt } = world(
      { body: DRAFT, published: { number: 1, body: PUBLISHED }, visibility: 'restricted' },
      rows,
      renders,
    );
    interrupt(async () => {
      const change: Record<Meanwhile, () => unknown> = {
        何も起きない: () => {},
        公開し直した: () => Object.assign(shown, { published: { number: 2, body: PUBLISHED } }),
        読めなくなった: () => Object.assign(current, { readers: [] }),
        ノートを引き継いだ: () => Object.assign(current, { ownerId: 'u-4' }),
        受け付けなくなった: () => Object.assign(shown, { acceptsComments: false }),
        非公開になった: () => Object.assign(current, { visibility: 'private' }),
        ゴミ箱に入った: () => Object.assign(current, { deletedAt: at }),
      };
      change[meanwhile]();
    });
    try {
      const result = await createReaderSuggestion(
        deps,
        session('u-4'),
        NOTE,
        reading(SELECTIONS[selection].input),
      );
      const added = suggestions.slice(before).map((s) => ({
        content: s.content,
        reason: s.reason,
        category: s.category,
        priority: s.priority,
        evidence: s.evidence,
        origin: s.origin,
        createdAt: s.createdAt.toISOString(),
        status: s.status,
      }));
      observe('登録', {
        kind: result.kind,
        id: result.kind === 'saved' ? result.suggestion.id : null,
        added: added[0] ?? null,
        revision: result.kind === 'revision_changed' ? result.revision : null,
      });
      observe('下書き', { body: current.body, version: current.version });
    } catch (error) {
      observe('登録', String(error));
    }
  },
  check: (_, trace, model) =>
    differs('登録', '読んだ版の 1 か所だけを 1 回預かる', trace[0]?.value, model) ??
    differs('下書き', '下書きを変えない', trace[1]?.value, { body: DRAFT, version: 5 }) ??
    pass,
  calibrations: [
    {
      name: '送り直しで 2 件になる',
      history: { enumerated: '1 か所の文 何も起きない 同じ案がmineのopen ほかに0・0・0件' },
      law: '読んだ版の 1 か所だけを 1 回預かる',
      corrupt: (trace) =>
        trace.map((o, i) =>
          i === 0 ? { ...o, value: { ...(o.value as object), id: 'new-1' } } : o,
        ),
    },
    {
      name: '届いた案を下書きに入れる',
      history: { enumerated: '1 か所の文 何も起きない ほかに0・0・0件' },
      law: '下書きを変えない',
      corrupt: (trace) =>
        trace.map((o, i) =>
          i === 1 ? { ...o, value: { ...(o.value as object), version: 6 } } : o,
        ),
    },
  ],
});
