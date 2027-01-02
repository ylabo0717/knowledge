import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteDraft, SessionViewer, TokenViewer, Viewer } from '../domain/note.js';
import type { PeerReview, PeerReviewState, ReviewManuscript } from '../domain/peer-review.js';
import type { Suggestion, SuggestionContent, SuggestionSender } from '../domain/suggestion.js';
import type {
  AttachmentRepository,
  NewPeerReviews,
  NewSuggestion,
  NoteForSuggestion,
  PeerReviewRepository,
  SuggestionRepository,
} from '../ports/index.js';
import { textOf } from '../verification/line-body.js';
import { canReadAttachment } from './attachments.js';
import { memorySettingGroup } from './memory-setting-group.js';
import {
  cancelPeerReview,
  confirmPeerReview,
  diffManuscripts,
  diffWithDraft,
  listPeerReviews,
  listReceivedPeerReviews,
  type PeerSuggestionInput,
  readPeerReview,
  requestPeerReviews,
  suggestOnManuscript,
} from './peer-reviews.js';
import {
  applySuggestion,
  closeSuggestion,
  listSuggestions,
  withdrawPeerSuggestion,
  withdrawReaderSuggestion,
} from './suggestions.js';

/** 人に頼む原稿の確認。だれが読めるかの決まりだけは domain/peer-review.oracle.test.ts でも確かめる */

const NOW = new Date('2027-01-02T10:00:00+09:00');
const EARLIER = new Date('2027-01-01T10:00:00+09:00');
const NOTE = 'n-1';
/** これが入った本文は、変換しきれないことにする */
const COMPLEX = '複雑';
/** 原稿にあって、いまの下書きにない文と、その逆 */
const FROZEN = '頼んだときの文';
const LIVE = 'まだ見せていない文';
const FILE = '00000000-0000-7000-8000-00000000000a';
const OTHERS_FILE = '00000000-0000-7000-8000-00000000000b';

const session = (userId: string, role: SessionViewer['role'] = 'member'): SessionViewer => ({
  kind: 'session',
  userId,
  role,
});
const token = (userId: string): TokenViewer => ({
  kind: 'token',
  userId,
  tokenId: `t-${userId}`,
  scopes: ['notes:read', 'notes:suggest'],
});
const owner = session('u-owner');
const reviewer = session('u-reviewer');

const person = (id: string) => ({ id, handle: id, displayName: id, disabled: false });
const reviewBy = (id: string, over: Partial<PeerReview> = {}): PeerReview => ({
  id,
  noteId: NOTE,
  manuscriptId: `m-${over.version ?? 5}`,
  version: 5,
  owner: person('u-owner'),
  reviewer: person('u-reviewer'),
  message: null,
  createdAt: EARLIER,
  state: { kind: 'requested' },
  ...over,
});
const manuscript = (version: number, body = FROZEN): ReviewManuscript => ({
  id: `m-${version}`,
  noteId: NOTE,
  version,
  title: `題${version}`,
  body,
  html: `<p>${body}</p>`,
  createdAt: EARLIER,
});
const sent = (over: Partial<Suggestion> = {}): Suggestion => ({
  id: 's-1',
  noteId: NOTE,
  content: { kind: 'remark', original: null, replacement: null },
  reason: 'よい',
  category: null,
  priority: null,
  evidence: null,
  origin: {
    kind: 'peer',
    userId: 'u-reviewer',
    displayName: 'u-reviewer',
    reviewId: 'p-1',
    baseVersion: 5,
    byAgent: false,
  },
  createdAt: EARLIER,
  status: 'open',
  closedBy: null,
  closedAt: null,
  reply: null,
  appliedVersion: null,
  ...over,
});

const isFrom = ({ origin }: Suggestion, sender: SuggestionSender | null) =>
  sender === null ||
  (sender.kind === 'peer'
    ? origin.kind === 'peer' && origin.reviewId === sender.reviewId
    : sender.kind === origin.kind);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** 1 つのノートと、その依頼と案だけを持つ保存先。約束は packages/adapters の共通テストと同じ */
function world(
  note: Partial<{ body: string; coEditors: string[]; deletedAt: Date | null }> = {},
  reviews: PeerReview[] = [],
  suggestions: Suggestion[] = [],
  manuscripts: ReviewManuscript[] = [manuscript(4), manuscript(5)],
) {
  let count = 0;
  const { body = FROZEN, coEditors = ['u-coeditor'], deletedAt = null } = note;
  const current = {
    ownerId: 'u-owner',
    coEditors: coEditors.map(person),
    readers: [person('u-reader')],
    visibility: 'public',
    deletedAt,
    title: '題5',
    body,
    version: 5,
    publishedRevision: null,
    acceptsComments: false,
    session: null,
    relations: [],
  };
  const events: string[] = [];
  const shared = new Map<string, string[]>([['m-5', [FILE]]]);
  /** 行をロックする直前に 1 回だけ割り込むこと */
  let interruption: (() => void) | null = null;
  const locked = () => {
    const run = interruption;
    interruption = null;
    run?.();
    return { ...current } as unknown as NoteForSuggestion;
  };
  const draft = () => ({ ...current, id: NOTE }) as unknown as NoteDraft;
  const find = (id: string) => reviews.find((r) => r.id === id) ?? null;
  const inNote = () => ({ ownerId: current.ownerId, deletedAt: current.deletedAt });
  const active = () => reviews.filter(({ state }) => state.kind !== 'canceled');
  const received = (userId: string) =>
    active()
      .filter((r) => r.reviewer.id === userId)
      .map((r) => ({
        review: r,
        note: inNote(),
        title: manuscripts.find(({ id }) => id === r.manuscriptId)?.title ?? 'ない',
      }));
  const add = (content: SuggestionContent, { sender, ...rest }: NewSuggestion): Suggestion => {
    if (sender.kind !== 'peer') throw new Error('頼まれた人のほかの案を足した');
    const { reviewId, baseVersion } = sender;
    const userId = find(reviewId)?.reviewer.id ?? 'ない';
    const byAgent = sender.tokenId !== null;
    const origin = { kind: 'peer', userId, displayName: userId, reviewId, baseVersion, byAgent };
    const saved = { ...sent(), ...rest, content, origin } as Suggestion;
    suggestions.push(saved);
    return saved;
  };
  const peerReviews: PeerReviewRepository = {
    create: async (_, decide) => {
      const decided = decide(locked(), active());
      if ('kind' in decided) return decided;
      const { attachmentIds, ...fresh } = (decided as NewPeerReviews).manuscript;
      let used = manuscripts.find(({ version }) => version === fresh.version);
      if (used === undefined) {
        used = { ...fresh, noteId: NOTE };
        manuscripts.push(used);
        shared.set(used.id, attachmentIds);
      }
      const { id: manuscriptId, version } = used;
      const { ownerId, message, reviewers } = decided as NewPeerReviews;
      const added = reviewers.map(({ id, userId }) =>
        reviewBy(id, {
          ...{ manuscriptId, version, message, createdAt: fresh.createdAt },
          ...{ owner: person(ownerId), reviewer: person(userId) },
        }),
      );
      reviews.push(...added);
      events.push(...added.map(({ id }) => `requested ${id}`));
      return { added };
    },
    settle: async (_, id, decide) => {
      const row = locked();
      const found = find(id);
      const decided = decide(row, found && { ...found });
      if ('kind' in decided) return decided;
      if (found === null) throw new Error('ない依頼を変えた');
      const { state } = decided as { state: PeerReviewState };
      if (same(state, found.state)) throw new Error('同じ状態に変えた');
      if (state.kind === 'confirmed') events.push(`confirmed ${id}`);
      return { ...Object.assign(found, { state }) };
    },
    suggest: async (_, id, content, decide) => {
      const row = locked();
      const decided = decide({
        note: row,
        review: find(id),
        same: suggestions.filter((s) => same(s.content, content)),
        open: suggestions.filter(({ status }) => status === 'open'),
      });
      return 'kind' in decided ? decided : add(content, decided as NewSuggestion);
    },
    find: async (id) => {
      const review = find(id);
      return review && { review: { ...review }, note: inNote() };
    },
    findManuscript: async (id) => manuscripts.find((m) => m.id === id) ?? null,
    listForNote: async (_, ownerId, limit) =>
      reviews
        .filter((r) => r.owner.id === ownerId)
        .slice(0, limit)
        .map((review) => {
          const frozen = manuscripts.find(({ id }) => id === review.manuscriptId);
          return {
            review,
            changed: frozen?.title !== current.title || frozen.body !== current.body,
          };
        }),
    listReceived: async (userId) => received(userId),
    listSharing: async (attachmentId, userId) =>
      received(userId).filter(({ review }) =>
        shared.get(review.manuscriptId)?.includes(attachmentId),
      ),
    usedAttachmentIds: async () => [],
    removeAll: async () => {},
  };
  const repository = {
    find: async (_: string, id: string) => suggestions.find((s) => s.id === id) ?? null,
    listOpen: async (_: string, sender: SuggestionSender | null) =>
      suggestions.filter((s) => s.status === 'open' && isFrom(s, sender)),
    listClosed: async (_: string, sender: SuggestionSender | null) =>
      suggestions.filter((s) => s.status !== 'open' && isFrom(s, sender)),
    close: async (_: string, id: string, decide: Parameters<SuggestionRepository['close']>[2]) => {
      const row = locked();
      const found = suggestions.find((s) => s.id === id) ?? null;
      const decided = decide(row, found && { ...found });
      if ('kind' in decided) return decided;
      const { outcome: status, by: closedBy, at: closedAt, reply } = decided;
      return { ...Object.assign(found ?? {}, { status, closedBy, closedAt, reply }) };
    },
  } as unknown as SuggestionRepository;
  const deps = {
    notes: {
      findDraft: async (id: string) => (id === NOTE ? draft() : null),
      findDraftHead: async (id: string) => (id === NOTE ? draft() : null),
      findById: async () => null,
      resolveLinks: async () => [],
      listWriters: async () => [],
      listAttachmentWriters: async () => [{ attachmentId: OTHERS_FILE, writerId: 'u-coeditor' }],
      isAttachmentListedFor: async () => false,
      findSummaries: async () => [],
    },
    peerReviews,
    suggestions: repository,
    comments: { noteIdsUsingAttachment: async () => [] },
    settingGroups: memorySettingGroup<'siteGuide'>('siteGuide', null).settingGroups,
    attachments: {
      findById: async (id: string) => ({ id, uploaderId: 'u-owner' }),
      // どのファイルも、持ち主がアップロードしたもの
      findUploaded: async (writers: Parameters<AttachmentRepository['findUploaded']>[0]) =>
        writers.filter(({ writerId }) => writerId === 'u-owner'),
    },
    users: {
      // 返る順は決まっていない（UserRepository）
      findActiveByHandles: async (handles: string[]) =>
        handles
          .filter((handle) => handle.startsWith('u-'))
          .map((handle) => ({ userId: handle, handle, displayName: handle }))
          .reverse(),
    },
    ids: { newId: () => `new-${++count}` },
    clock: { now: () => NOW },
    markdown: {
      textBlocks: async (text: string) => (text.includes(COMPLEX) ? null : textOf(text)),
      render: async (text: string) =>
        text.includes(COMPLEX) ? null : { html: `<p>${text}</p>`, headings: [] },
    },
  } as unknown as Parameters<typeof requestPeerReviews>[0] &
    Parameters<typeof canReadAttachment>[0] &
    Parameters<typeof applySuggestion>[0] & { peerReviews: PeerReviewRepository };
  return {
    ...{ deps, current, reviews, suggestions, manuscripts, events, shared },
    interrupt: (run: () => void) => {
      interruption = run;
    },
    /** 行をロックせずに断ったときは、割り込むはずだったことが、答えのあとに起きる */
    finish: () => {
      locked();
    },
  };
}

/* ---------- だれが何をできるか ---------- */

const PEOPLE = {
  持ち主: owner,
  共同編集者: session('u-coeditor'),
  頼まれた人: reviewer,
  頼まれた人のトークン: token('u-reviewer'),
  同じ原稿を頼まれたほかの人: session('u-another'),
  '引き継いだ人・ほかの人': session('u-heir'),
  公開ノートの読者: session('u-reader'),
  管理者: session('u-admin', 'admin'),
  持ち主のトークン: token('u-owner'),
} as const;
type Person = keyof typeof PEOPLE;
const SITUATIONS = [
  '依頼中',
  '確認済み',
  '取り消し',
  'ゴミ箱',
  '引き継ぎ',
  '頼まれた人が引き継ぎ',
] as const;
type Situation = (typeof SITUATIONS)[number];
const READS = [
  '書き手の一覧',
  '下書きとの差分',
  '受け取った一覧',
  '原稿を読む',
  '原稿どうしの差分',
  '添付を読む',
] as const;
const WRITES = ['取り消す', '確認済みにする', '案を返す', '案を取り下げる'] as const;
/** 契約の認証が、トークンを断る操作 */
const SESSION_ONLY: readonly string[] = ['取り消す', '確認済みにする'];
interface Access {
  who: Person;
  situation: Situation;
  action: (typeof READS)[number] | (typeof WRITES)[number];
  /** 読んでから、行をロックするまでに起きる */
  late: boolean;
}

const COMMENT: PeerSuggestionInput = {
  ...{ original: null, around: null, replacement: null },
  reason: '読みやすい',
};

function happen(w: ReturnType<typeof world>, situation: Situation) {
  const [first, second] = w.reviews;
  if (first === undefined || second === undefined) throw new Error('依頼がない');
  if (situation === '確認済み') first.state = { kind: 'confirmed', at: EARLIER };
  if (situation === '取り消し') first.state = { kind: 'canceled', at: EARLIER, confirmedAt: null };
  if (situation === 'ゴミ箱') w.current.deletedAt = EARLIER;
  if (situation === '引き継ぎ') w.current.ownerId = 'u-heir';
  if (situation === '頼まれた人が引き継ぎ') w.current.ownerId = 'u-reviewer';
}

oracleProperty({
  id: 'peer-review-access',
  owns: [
    'src/usecases/peer-reviews.ts#listPeerReviews',
    'src/usecases/peer-reviews.ts#diffWithDraft',
    'src/usecases/peer-reviews.ts#cancelPeerReview',
    'src/usecases/peer-reviews.ts#listReceivedPeerReviews',
    'src/usecases/peer-reviews.ts#readPeerReview',
    'src/usecases/peer-reviews.ts#diffManuscripts',
    'src/usecases/peer-reviews.ts#confirmPeerReview',
    'src/usecases/peer-reviews.ts#suggestOnManuscript',
    'src/usecases/peer-reviews.ts#findReadable',
    'src/usecases/suggestions.ts#withdrawPeerSuggestion',
    'src/usecases/attachments.ts#findReadable',
  ],
  law: {
    statement:
      '原稿とそのファイルを読み、案を返し、確認済みにできるのは、頼まれた本人だけ。取り消し・ゴミ箱・引き継ぎのあとは、読む途中で起きても、ない依頼と同じに断り、何も書かない（自分の案の取り下げだけは、取り消しと行き違ったら、先に取り下げたことにする）。頼まれた人への答えに、いまの下書きの文は入らない。書き手の一覧と差分は下書きを読める人だけに、いまの持ち主が頼んだ分だけを見せ、取り消せるのは持ち主だけ。管理者・公開ノートの読者・ほかの原稿を頼まれた人に特例はない。',
    authority: 'issue #235 の受け入れ条件（選んだ人だけに、頼んだときの原稿だけを見せる）',
    limits:
      '頼む操作は peer-review-request、操作の順番は peer-review-order で確かめる。トークンで取り消しと確認ができないことは、契約の認証（apps/api）で確かめる。',
  },
  histories: (Object.keys(PEOPLE) as Person[]).flatMap((who) =>
    SITUATIONS.flatMap((situation) => [
      ...READS.map((action): Access => ({ who, situation, action, late: false })),
      ...WRITES.filter(
        (action) => PEOPLE[who].kind === 'session' || !SESSION_ONLY.includes(action),
      ).flatMap((action) =>
        [false, true].map((late): Access => ({ who, situation, action, late })),
      ),
    ]),
  ),
  label: ({ who, situation, action, late }) =>
    `${who}が${action}（${late ? 'ロックの前に' : ''}${situation}）`,
  model: ({ who, situation, action, late }) => {
    const handed = situation === '引き継ぎ' || situation === '頼まれた人が引き継ぎ';
    const asked = who === '頼まれた人' || who === '頼まれた人のトークン';
    const reads = asked && (situation === '依頼中' || situation === '確認済み');
    const holder = {
      引き継ぎ: ['引き継いだ人・ほかの人'],
      頼まれた人が引き継ぎ: ['頼まれた人', '頼まれた人のトークン'],
    }[situation as string] ?? ['持ち主', '持ち主のトークン'];
    const writes = situation !== 'ゴミ箱' && (who === '共同編集者' || holder.includes(who));
    const state =
      { 確認済み: 'confirmed', 取り消し: 'canceled' }[situation as string] ?? 'requested';
    const said = (answer: unknown, change = {}) => ({
      ...{ answer, leaked: false, added: 0, withdrawn: false, state },
      ...change,
    });
    switch (action) {
      case '書き手の一覧':
        return said(writes ? (handed ? [] : ['p-1', 'p-2', 'p-0']) : null);
      case '下書きとの差分':
        return said(
          writes && !handed ? { from: '題5', to: '題6', lines: [`-${FROZEN}`, `+${LIVE}`] } : null,
          { leaked: writes && !handed },
        );
      case '取り消す':
        if (!writes) return said('not_found');
        if (who === '共同編集者') return said('forbidden');
        return handed ? said('not_found') : said('canceled', { state: 'canceled' });
      case '受け取った一覧': {
        if (situation === 'ゴミ箱' || handed) return said([]);
        if (who === '同じ原稿を頼まれたほかの人') return said(['p-2 題5']);
        if (!asked) return said([]);
        return said(reads ? ['p-1 題5', 'p-0 題4'] : ['p-0 題4']);
      }
      case '原稿を読む':
        return said(
          reads
            ? {
                title: '題5',
                body: FROZEN,
                html: `<p>${FROZEN}</p>`,
                others: ['p-0'],
                own: ['s-1'],
              }
            : null,
        );
      case '原稿どうしの差分':
        return said(reads ? { from: '題4', to: '題5', lines: [`-前の文`, `+${FROZEN}`] } : null);
      case '添付を読む': {
        if (who === '持ち主' || who === '持ち主のトークン') return said(true);
        const another = who === '同じ原稿を頼まれたほかの人';
        return said(reads || (another && situation !== 'ゴミ箱' && !handed));
      }
      case '確認済みにする':
        return reads ? said('confirmed', { state: 'confirmed' }) : said('not_found');
      case '案を返す':
        return reads ? said('saved', { added: 1 }) : said('not_found');
      case '案を取り下げる': {
        // 引き継いだ人は、自分の案を決められないので、取り下げだけはできる。取り消しと行き違ったときは、先に取り下げたことにする
        const before = late && situation === '取り消し';
        const mine = who === '頼まれた人' && (reads || writes || before);
        return mine ? said('closed', { withdrawn: true }) : said('not_found');
      }
    }
  },
  driver: async ({ who, situation, action, late }, observe) => {
    const viewer = PEOPLE[who];
    const w = world(
      {},
      [
        reviewBy('p-1'),
        reviewBy('p-2', { reviewer: person('u-another') }),
        reviewBy('p-0', { version: 4 }),
      ],
      [sent(), sent({ id: 's-2', origin: { ...sent().origin, reviewId: 'p-0' } as never })],
      [manuscript(4, '前の文'), manuscript(5)],
    );
    Object.assign(w.current, { title: '題6', body: LIVE, version: 6 });
    if (late) w.interrupt(() => happen(w, situation));
    else happen(w, situation);
    const lines = (found: Awaited<ReturnType<typeof diffManuscripts>>) =>
      found && {
        from: found.from.title,
        to: found.to.title,
        lines: found.lines.map(({ op, text }) => `${op === 'delete' ? '-' : '+'}${text}`),
      };
    /** 答えと、そこに見せてはいけない文が入っていないかを調べる、応答の全体 */
    const run = async (): Promise<{ answer: unknown; whole?: unknown }> => {
      const { deps } = w;
      switch (action) {
        case '書き手の一覧': {
          const whole = await listPeerReviews(deps, viewer, NOTE);
          return { whole, answer: whole?.map(({ review }) => review.id) ?? null };
        }
        case '下書きとの差分': {
          const whole = await diffWithDraft(deps, viewer, NOTE, 'p-1');
          return { whole, answer: lines(whole) };
        }
        case '受け取った一覧': {
          const whole = await listReceivedPeerReviews(deps, viewer);
          return { whole, answer: whole.map(({ review, title }) => `${review.id} ${title}`) };
        }
        case '原稿を読む': {
          const whole = await readPeerReview(deps, viewer, 'p-1');
          return {
            whole,
            answer: whole && {
              title: whole.manuscript.title,
              body: whole.manuscript.body,
              html: whole.manuscript.html,
              others: whole.others.map(({ review }) => review.id),
              own: whole.suggestions.map(({ id }) => id),
            },
          };
        }
        case '原稿どうしの差分': {
          const whole = await diffManuscripts(deps, viewer, 'p-1', 'p-0');
          return { whole, answer: lines(whole) };
        }
        case '添付を読む':
          return { answer: await canReadAttachment(deps, viewer, FILE) };
        case '案を返す': {
          const whole = await suggestOnManuscript(deps, viewer, 'p-1', COMMENT);
          return { whole, answer: whole.kind };
        }
        case '案を取り下げる': {
          const whole = await withdrawPeerSuggestion(deps, viewer, 'p-1', 's-1');
          return { whole, answer: whole.kind };
        }
        default: {
          if (viewer.kind !== 'session') throw new Error('契約の認証が断る');
          const whole =
            action === '取り消す'
              ? await cancelPeerReview(deps, viewer, NOTE, 'p-1')
              : await confirmPeerReview(deps, viewer, 'p-1');
          return { whole, answer: whole.kind };
        }
      }
    };
    try {
      const { answer, whole } = await run();
      w.finish();
      const text = JSON.stringify(whole ?? null);
      observe('結果', {
        answer,
        leaked: text.includes(LIVE) || text.includes('題6'),
        added: w.suggestions.length - 2,
        withdrawn: w.suggestions[0]?.status === 'withdrawn',
        state: w.reviews[0]?.state.kind,
      });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('結果', '頼まれた本人だけが、頼んだときの原稿だけを読む', trace[0]?.value, expected) ??
    pass,
  calibrations: [
    {
      name: '取り消したあとも案を足す',
      history: { enumerated: '頼まれた人が案を返す（ロックの前に取り消し）' },
      law: '頼まれた本人だけが、頼んだときの原稿だけを読む',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), answer: 'saved', added: 1 } })),
    },
    {
      name: '管理者に原稿を見せる',
      history: { enumerated: '管理者が添付を読む（依頼中）' },
      law: '頼まれた本人だけが、頼んだときの原稿だけを読む',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), answer: true } })),
    },
    {
      name: 'いまの下書きの文を返す',
      history: { enumerated: '頼まれた人が原稿を読む（依頼中）' },
      law: '頼まれた本人だけが、頼んだときの原稿だけを読む',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), leaked: true } })),
    },
  ],
});

/* ---------- 頼む ---------- */

/** 頼む前に、その人にもうある依頼 */
const PRIOR = {
  なし: null,
  同じ版で依頼中: {},
  同じ版で確認済み: { state: { kind: 'confirmed', at: EARLIER } },
  同じ版で取り消し: { state: { kind: 'canceled', at: EARLIER, confirmedAt: null } },
  前の版で依頼中: { version: 4 },
  前の持ち主が依頼中: { owner: person('u-before') },
} satisfies Record<string, Partial<PeerReview> | null>;
type Prior = keyof typeof PRIOR;
const ASKED = {
  '1 人': ['u-a'],
  '2 人': ['u-a', 'u-b'],
  同じ人を重ねて: ['u-a', 'u-a'],
  共同編集者: ['u-coeditor'],
  いない人と一緒に: ['u-a', 'nobody'],
  自分と一緒に: ['u-a', 'u-owner'],
} as const;
const MOVED = ['進んでいない', '読む前に進んだ', 'ロックの前に進んだ'] as const;
const ASKERS = ['持ち主', '共同編集者', '公開ノートの読者', '管理者'] as const;
interface Asking {
  who: (typeof ASKERS)[number];
  asked: keyof typeof ASKED;
  a: Prior;
  b: Prior;
  moved: (typeof MOVED)[number];
  complex: boolean;
  /** ほかの人に頼んで、取り消していない依頼の数 */
  others: number;
}
const asking: Asking = {
  who: '持ち主',
  asked: '2 人',
  ...({ a: 'なし', b: 'なし', moved: '進んでいない', complex: false, others: 0 } as const),
};
const PRIORS = Object.keys(PRIOR) as Prior[];

oracleProperty({
  id: 'peer-review-request',
  owns: [
    'src/usecases/peer-reviews.ts#requestPeerReviews',
    'src/usecases/peer-reviews.ts#frozen',
    'src/usecases/notes.ts#draftResolvers',
    'src/usecases/notes.ts#shownFiles',
  ],
  law: {
    statement:
      '頼めるのは持ち主だけで、選んだ人の全員に、見ている版の原稿の依頼がちょうど 1 つずつ残る。同じ版の、取り消していない依頼がもうある人には新しく作らず、全員にあれば、版が進んだあとの送り直しでも同じ依頼を返す。頼めない人が 1 人でもいるか、版が違うか、原稿を変換できないか、依頼が 100 件を超えるなら、だれにも頼まない。原稿には、頼んだときの題と本文と、書き手に見せる権利のあるファイルだけを写す。',
    authority: 'issue #235 と、CLAUDE.md の「失敗: 応答だけが届かずに送り直す」',
    limits:
      '2 人まで。同時に頼んだときに 1 つになることは、保存先の共通テストと一意索引（packages/adapters）で確かめる。',
  },
  histories: [
    ...ASKERS.flatMap((who) =>
      (Object.keys(ASKED) as Asking['asked'][]).flatMap((asked) =>
        MOVED.map((moved): Asking => ({ ...asking, who, asked, moved })),
      ),
    ),
    ...PRIORS.flatMap((a) =>
      PRIORS.flatMap((b) =>
        MOVED.flatMap((moved) =>
          [false, true].map((complex): Asking => ({ ...asking, a, b, moved, complex })),
        ),
      ),
    ),
    ...[97, 98, 99, 100].flatMap((others) =>
      (['なし', '同じ版で依頼中', '前の持ち主が依頼中'] as const).flatMap((a) =>
        (['なし', '同じ版で依頼中'] as const).map((b): Asking => ({ ...asking, a, b, others })),
      ),
    ),
  ].filter(
    (one, i, all) => all.findIndex((other) => JSON.stringify(other) === JSON.stringify(one)) === i,
  ),
  label: ({ who, asked, a, b, moved, complex, others }) =>
    `${who}が${asked}に頼む a:${a} b:${b} ${moved}${complex ? ' 変換できない' : ''} ほかに${others}件`,
  model: ({ who, asked, a, b, moved, complex, others }) => {
    const refused = (answer: string) => ({ answer, rows: [], events: 0, files: null });
    if (who === '公開ノートの読者' || who === '管理者') return refused('not_found');
    if (who === '共同編集者') return refused('forbidden');
    if (asked === 'いない人と一緒に') return refused('user_not_found nobody');
    if (asked === '自分と一緒に') return refused('user_not_found u-owner');
    const prior: Record<string, Prior> = { 'u-a': a, 'u-b': b };
    const has = (id: string) => {
      const found = prior[id] ?? 'なし';
      return found === '同じ版で依頼中' || found === '同じ版で確認済み';
    };
    const people = [...new Set<string>(ASKED[asked])];
    const fresh = people.filter((id) => !has(id));
    const kept = Object.keys(prior).filter(
      (id) => has(id) || prior[id] === '前の版で依頼中',
    ).length;
    if (fresh.length > 0) {
      if (moved !== '進んでいない') return refused('conflict');
      if (complex) return refused('too_complex');
      if (others + kept + fresh.length > 100) return refused('too_many');
    }
    return {
      answer: 'requested',
      rows: people.map((id) => `${id} ${has(id) ? 'もとの依頼' : '新しい依頼'} v5`),
      events: fresh.length,
      files: fresh.length === 0 ? null : [FILE],
    };
  },
  driver: async ({ who, asked, a, b, moved, complex, others }, observe) => {
    const body = `![図](/files/${FILE}/a.png)![人の図](/files/${OTHERS_FILE}/b.png)${complex ? COMPLEX : ''}`;
    const before = [...Array(others).keys()].map((i) =>
      reviewBy(`o-${i}`, { version: 3, reviewer: person(`o-${i}`) }),
    );
    for (const [name, prior] of [
      ['u-a', PRIOR[a]],
      ['u-b', PRIOR[b]],
    ] as const) {
      if (prior !== null) before.push(reviewBy(`p-${name}`, { reviewer: person(name), ...prior }));
    }
    const w = world({ body }, before, [], [manuscript(4)]);
    const move = () => void Object.assign(w.current, { version: 6, body: LIVE });
    if (moved === '読む前に進んだ') move();
    if (moved === 'ロックの前に進んだ') w.interrupt(move);
    const count = w.reviews.length;
    try {
      const viewer = PEOPLE[who];
      if (viewer.kind !== 'session') throw new Error('契約の認証が断る');
      const result = await requestPeerReviews(w.deps, viewer, NOTE, 5, {
        reviewers: [...ASKED[asked]],
        message: '手順が合っているか見てください',
      });
      const added = w.reviews.slice(count);
      if (result.kind !== 'requested') {
        const handles = result.kind === 'user_not_found' ? ` ${result.handles.join()}` : '';
        if (added.length > 0) throw new Error('断ったのに、依頼を足した');
        observe('結果', {
          ...{ answer: `${result.kind}${handles}`, rows: [], files: null },
          events: w.events.length,
        });
        return;
      }
      const made = w.manuscripts.find(({ version }) => version === 5);
      if (added.length > 0 && (made?.body !== body || made.title !== '題5')) {
        throw new Error('頼んだときの題と本文を写していない');
      }
      if (added.some(({ message, createdAt }) => message === null || createdAt !== NOW)) {
        throw new Error('依頼文か日時がない');
      }
      observe('結果', {
        answer: result.kind,
        rows: result.reviews.map(
          (r) =>
            `${r.reviewer.id} ${added.some(({ id }) => id === r.id) ? '新しい依頼' : 'もとの依頼'} v${r.version}`,
        ),
        events: w.events.length,
        files: made ? w.shared.get(made.id) : null,
      });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('結果', '全員に 1 つずつか、だれにも頼まない', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '送り直しで 2 つ目を作る',
      history: {
        enumerated: '持ち主が2 人に頼む a:同じ版で依頼中 b:同じ版で依頼中 読む前に進んだ ほかに0件',
      },
      law: '全員に 1 つずつか、だれにも頼まない',
      corrupt: () => [
        {
          checkpoint: '結果',
          value: {
            answer: 'requested',
            rows: ['u-a 新しい依頼 v5', 'u-b 新しい依頼 v5'],
            ...{ events: 2, files: [FILE] },
          },
        },
      ],
    },
    {
      name: 'ほかの人のファイルまで見せる',
      history: {
        enumerated: '持ち主が2 人に頼む a:なし b:なし 進んでいない ほかに0件',
      },
      law: '全員に 1 つずつか、だれにも頼まない',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: { ...(o.value as object), files: [FILE, OTHERS_FILE] },
        })),
    },
  ],
});

/* ---------- 起こりうる順番 ---------- */

const STEPS = [
  '頼む',
  '確認',
  '取り消し',
  '案を返す',
  '下書きを書く',
  'ゴミ箱に入れる',
  'ゴミ箱から戻す',
  '引き継ぐ',
] as const;
type Run = (typeof STEPS)[number];
/** during は、行をロックする直前に割り込むこと */
interface Step {
  run: Run;
  during?: Run;
}
const LOCKING = ['頼む', '確認', '取り消し', '案を返す'] as const;
const single = STEPS.map((run): Step => ({ run }));
const interrupted = LOCKING.flatMap((run) => STEPS.map((during): Step => ({ run, during })));
const orders: Step[][] = [
  ...[...single, ...interrupted].map((a) => [a]),
  ...[...single, ...interrupted].flatMap((a) => single.map((b) => [a, b])),
  ...single.flatMap((a) => [...single, ...interrupted].map((b) => [a, b])),
  ...single.flatMap((a) => single.flatMap((b) => single.map((c) => [a, b, c]))),
].filter(
  (one, i, all) => all.findIndex((other) => JSON.stringify(other) === JSON.stringify(one)) === i,
);

interface State {
  version: number;
  trashed: boolean;
  handed: boolean;
  /** 依頼を、足した順に。1 つめは、始めからある版 5 の依頼 */
  requests: ('requested' | 'confirmed' | 'canceled' | 'confirmed→canceled')[];
  sent: number;
  events: string[];
}

/** 1 つの操作で、答えと残るもの。頼まれた人は、いちばん新しい依頼を使う */
function after(state: State, { run, during }: Step): { state: State; answers: string[] } {
  const now = state.requests.at(-1);
  const closed = now !== 'requested' && now !== 'confirmed';
  // 読んだときに断るものは、行を待たない。取り消しだけは、初めから行をロックして決める
  const refused =
    (run !== '取り消し' && (state.trashed || state.handed)) ||
    (run !== '取り消し' && run !== '頼む' && closed);
  if (during !== undefined && !refused) {
    const between = after(state, { run: during });
    // 割り込みで頼み直されても、もう開いている依頼を使い続ける
    const target = state.requests.length - 1;
    const next = act(between.state, run, target);
    return { state: next.state, answers: [...between.answers, ...next.answers] };
  }
  return act(state, run, state.requests.length - 1);
}

function act(state: State, run: Run, target: number): { state: State; answers: string[] } {
  const said = (answer: string, next: Partial<State> = {}) => ({
    state: { ...state, ...next },
    answers: [answer],
  });
  const now = state.requests[target];
  const live = now === 'requested' || now === 'confirmed';
  const hidden = state.trashed || state.handed;
  const settled = (kind: State['requests'][number]) => state.requests.with(target, kind);
  switch (run) {
    case '下書きを書く':
      return said('ok', { version: state.version + 1 });
    case 'ゴミ箱に入れる':
      return said('ok', { trashed: true });
    case 'ゴミ箱から戻す':
      return said('ok', { trashed: false });
    case '引き継ぐ':
      return said('ok', { handed: true });
    case '頼む':
      // いつも版 5 を見て頼む。取り消していない版 5 の依頼があれば、それが答え
      if (hidden) return said('not_found');
      if (state.requests.some((kind) => kind === 'requested' || kind === 'confirmed')) {
        return said('requested');
      }
      if (state.version !== 5) return said('conflict');
      return said('requested', {
        requests: [...state.requests, 'requested'],
        events: [...state.events, 'requested'],
      });
    case '取り消し':
      if (hidden) return said('not_found');
      return said('canceled', live ? { requests: settled(CANCELED[now]) } : {});
    case '確認':
      if (hidden || !live) return said('not_found');
      return said(
        'confirmed',
        now === 'requested'
          ? { requests: settled('confirmed'), events: [...state.events, 'confirmed'] }
          : {},
      );
    case '案を返す':
      if (hidden || !live) return said('not_found');
      return said('saved', { sent: state.sent + 1 });
  }
}
const CANCELED = { requested: 'canceled', confirmed: 'confirmed→canceled' } as const;

oracleProperty({
  id: 'peer-review-order',
  owns: [
    'src/usecases/peer-reviews.ts#requestPeerReviews',
    'src/usecases/peer-reviews.ts#confirmPeerReview',
    'src/usecases/peer-reviews.ts#cancelPeerReview',
    'src/usecases/peer-reviews.ts#suggestOnManuscript',
  ],
  law: {
    statement:
      '頼む・確認する・取り消す・案を返す・書く・ゴミ箱・引き継ぎがどの順に起きても、読んでから書くまでに割り込んでも、確認と取り消しは 1 つの依頼に 1 回ずつだけ残り、知らせも 1 回だけ出る。見せるのをやめたあとの確認と案は断られて何も残らず、下書きを書いても、依頼の状態は変わらない。',
    authority: 'issue #235（依頼中でもいつでも公開・編集できる）と、CLAUDE.md の「順番」',
    limits: '操作は 3 つまで、割り込みは 1 つまで。行のロックは保存先の共通テストで確かめる。',
  },
  histories: orders,
  label: (steps) =>
    steps.map(({ run, during }) => (during ? `${run}（間に${during}）` : run)).join('→'),
  model: (steps) => {
    let state: State = {
      ...{ version: 5, trashed: false, handed: false, sent: 0 },
      ...{ requests: ['requested'], events: [] },
    };
    const answers: string[] = [];
    for (const step of steps) {
      const next = after(state, step);
      state = next.state;
      answers.push(...next.answers);
    }
    const { requests, sent: added, events } = state;
    return { answers, requests, sent: added, events };
  },
  driver: async (steps, observe) => {
    const w = world({}, [reviewBy('p-1', { reviewer: person('u-reviewer') })]);
    const answers: string[] = [];
    let comments = 0;
    /** 割り込む操作は、行を読まずに、いまの状態を書き換える */
    const operate = async (run: Run): Promise<string> => {
      const { deps, current, reviews } = w;
      const { id } = reviews.at(-1) ?? { id: 'ない' };
      switch (run) {
        case '下書きを書く':
          current.version += 1;
          current.body += '。';
          return 'ok';
        case 'ゴミ箱に入れる':
          current.deletedAt = NOW;
          return 'ok';
        case 'ゴミ箱から戻す':
          current.deletedAt = null;
          return 'ok';
        case '引き継ぐ':
          current.ownerId = 'u-heir';
          return 'ok';
        case '頼む': {
          const input = { reviewers: ['u-reviewer'], message: null };
          return (await requestPeerReviews(deps, owner, NOTE, 5, input)).kind;
        }
        case '確認':
          return (await confirmPeerReview(deps, reviewer, id)).kind;
        case '取り消し':
          return (await cancelPeerReview(deps, owner, NOTE, id)).kind;
        case '案を返す': {
          comments += 1;
          const input = { ...COMMENT, reason: `${comments}` };
          return (await suggestOnManuscript(deps, reviewer, id, input)).kind;
        }
      }
    };
    try {
      for (const { run, during } of steps) {
        if (during !== undefined) {
          // 割り込みは、行をロックする直前に終わりまで進む
          const between = operate;
          const { deps } = w;
          const original = { ...deps.peerReviews };
          const first =
            <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
            async (...args: A): Promise<R> => {
              Object.assign(deps.peerReviews, original);
              answers.push(await between(during));
              return call(...args);
            };
          Object.assign(deps.peerReviews, {
            create: first(original.create),
            settle: first(original.settle),
            suggest: first(original.suggest),
          });
          const said = await operate(run);
          Object.assign(deps.peerReviews, original);
          answers.push(said);
          continue;
        }
        answers.push(await operate(run));
      }
      observe('結果', {
        answers,
        requests: w.reviews.map(({ state }) =>
          state.kind === 'canceled' && state.confirmedAt !== null
            ? 'confirmed→canceled'
            : state.kind,
        ),
        sent: w.suggestions.length,
        events: w.events.map((event) => event.split(' ')[0]),
      });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('結果', '最初に決まったことだけが残る', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '取り消しと行き違った確認が残る',
      history: { enumerated: '確認（間に取り消し）' },
      law: '最初に決まったことだけが残る',
      corrupt: () => [
        {
          checkpoint: '結果',
          value: {
            answers: ['canceled', 'confirmed'],
            ...{ requests: ['confirmed'], sent: 0, events: ['confirmed'] },
          },
        },
      ],
    },
    {
      name: '確認の送り直しで、もう一度知らせる',
      history: { enumerated: '確認→確認' },
      law: '最初に決まったことだけが残る',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: { ...(o.value as object), events: ['confirmed', 'confirmed'] },
        })),
    },
  ],
});

/* ---------- 案の中身 ---------- */

const TEXT = '# 手順\n\nこれをを使う\n\n`コード`\n\n二度、二度\r\n最後';
interface Proposal {
  input: Partial<PeerSuggestionInput>;
  /** 預けられる中身。断るなら null */
  as: object | null;
}
const text = (original: string, replacement: string, paragraph: string, start: number) => ({
  ...{ kind: 'text', original, replacement },
  target: { heading: '手順', paragraph, start },
});
const remark = (original: string | null, replacement: string | null = null) => ({
  ...{ kind: 'remark', original, replacement },
});
const around = (prefix: string, suffix: string) => ({ prefix, suffix });
const PROPOSALS: Record<string, Proposal> = {
  原稿全体へのコメント: { input: {}, as: remark(null) },
  選んだ文へのコメント: { input: { original: 'これをを使う' }, as: remark('これをを使う') },
  Markdown_の文を直す: {
    input: { original: 'をを', replacement: 'を' },
    as: text('をを', 'を', 'これをを使う', 2),
  },
  コードを直す: {
    input: { original: '`コード`', replacement: '`別のコード`' },
    as: remark('`コード`', '`別のコード`'),
  },
  同じ文が二つある: {
    input: { original: '二度', replacement: '二回' },
    as: remark('二度', '二回'),
  },
  行をまたいで直す: {
    input: { original: '二度\n最後', replacement: '最後' },
    as: remark('二度\n最後', '最後'),
  },
  CRLF_で送っても同じ: {
    input: { original: '二度\r\n最後', replacement: '最後' },
    as: remark('二度\n最後', '最後'),
  },
  消す: { input: { original: 'をを', replacement: '' }, as: remark('をを', '') },
  記法になる文に直す: {
    input: { original: 'をを', replacement: '`を`' },
    as: remark('をを', '`を`'),
  },
  原稿にない文: { input: { original: 'ない文', replacement: 'ある文' }, as: null },
  画面で選んだ文を直す: {
    input: { original: 'をを', replacement: 'を', around: around('これ', '使う') },
    as: text('をを', 'を', 'これをを使う', 2),
  },
  画面で選んだ二つめの文を直す: {
    input: { original: '二度', replacement: '二回', around: around('二度、', '最後') },
    as: text('二度', '二回', '二度、二度', 3),
  },
  画面で選んだコードを直す: {
    input: { original: 'コード', replacement: '別の', around: around('使う', '二度') },
    as: remark('コード', '別の'),
  },
  画面で見出しと段落をまたいで選ぶ: {
    input: { original: '手順\nこれをを', around: around('', '使う') },
    as: remark('手順\nこれをを'),
  },
  画面のどこにもない文: {
    input: { original: 'ない文', around: around('これ', '使う') },
    as: null,
  },
  向きを変える字の入った文: {
    input: { original: 'をを', replacement: 'を\u202e' },
    as: null,
  },
  向きを変える字の入った文を画面から: {
    input: { original: 'をを', replacement: 'を\u202e', around: around('これ', '使う') },
    as: null,
  },
};
const AGAIN = ['1 回', '同じ案を続けて', '取り下げてから同じ案', '見送られてから同じ案'] as const;
interface Sending {
  name: string;
  again: (typeof AGAIN)[number];
  by: '画面' | 'トークン';
}

oracleProperty({
  id: 'peer-review-suggestion',
  owns: [
    'src/usecases/peer-reviews.ts#suggestOnManuscript',
    'src/usecases/peer-reviews.ts#contentOf',
    'src/usecases/suggestion-drafting.ts#remarkOf',
    'src/usecases/suggestion-drafting.ts#textOf',
    'src/usecases/suggestion-drafting.ts#textAt',
    'src/usecases/suggestion-drafting.ts#alreadySent',
    'src/domain/suggestion.ts#isOnScreen',
  ],
  law: {
    statement:
      '頼まれた人の案は、原稿の 1 か所の文字だけを替えられるときは修正提案に、ほかは書かれたとおりの文の指摘にして、どちらも書き手に届ける。原稿のどこにもない文への案と、読んだとおりと違う文になる字の入った案だけを断る。同じ案を続けて送っても 1 つだけ残り、見送られた案は出し直しても見送られたまま。取り下げた案は、また送れる。どのトークンからでも、送ったのが AI だと分かる。',
    authority:
      'issue #235（コメントと修正提案を返す）。コードの直しを断らないのは、手順の記事のコードを直す案が主な使い方だから',
    limits: `${Object.keys(PROPOSALS).length} 種類の案。段落の読み取りは packages/adapters の例で確かめる。`,
  },
  histories: Object.keys(PROPOSALS).flatMap((name) =>
    AGAIN.flatMap((again) =>
      (['画面', 'トークン'] as const).map((by): Sending => ({ name, again, by })),
    ),
  ),
  label: ({ name, again, by }) => `${name} ${again}（${by}）`,
  model: ({ name, again, by }) => {
    const content = PROPOSALS[name]?.as ?? null;
    if (content === null)
      return { answers: Array(again === '1 回' ? 1 : 2).fill('text_not_found'), rows: [] };
    const row = (status: string) => ({ content, status, byAgent: by === 'トークン', version: 5 });
    switch (again) {
      case '1 回':
        return { answers: ['saved'], rows: [row('open')] };
      case '同じ案を続けて':
        return { answers: ['saved', 'saved'], rows: [row('open')] };
      case '取り下げてから同じ案':
        return { answers: ['saved', 'saved'], rows: [row('withdrawn'), row('open')] };
      case '見送られてから同じ案':
        return { answers: ['saved', 'saved'], rows: [row('declined')] };
    }
  },
  driver: async ({ name, again, by }, observe) => {
    const w = world({}, [reviewBy('p-1')], [], [manuscript(5, TEXT)]);
    const viewer: Viewer = by === '画面' ? reviewer : token('u-reviewer');
    const input = { ...COMMENT, ...PROPOSALS[name]?.input };
    const send = async () => (await suggestOnManuscript(w.deps, viewer, 'p-1', input)).kind;
    try {
      const answers = [await send()];
      const [first] = w.suggestions;
      if (again === '取り下げてから同じ案' && first !== undefined) {
        await withdrawPeerSuggestion(w.deps, viewer, 'p-1', first.id);
      }
      if (again === '見送られてから同じ案' && first !== undefined) {
        await closeSuggestion(w.deps, owner, NOTE, first.id, { outcome: 'declined', reply: null });
      }
      if (again !== '1 回') answers.push(await send());
      observe('結果', {
        answers,
        rows: w.suggestions.map(({ content, status, origin }) => ({
          ...{ content, status },
          byAgent: origin.kind === 'peer' && origin.byAgent,
          version: origin.kind === 'peer' ? origin.baseVersion : null,
        })),
      });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('結果', '書かれたとおりに 1 つだけ届く', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '見送られた案をもう一度見せる',
      history: { enumerated: '原稿全体へのコメント 見送られてから同じ案（画面）' },
      law: '書かれたとおりに 1 つだけ届く',
      corrupt: (trace) =>
        trace.map((o) => {
          const value = o.value as { rows: object[] };
          return { ...o, value: { ...value, rows: [...value.rows, ...value.rows] } };
        }),
    },
    {
      name: 'コードへの案を断る',
      history: { enumerated: 'コードを直す 1 回（画面）' },
      law: '書かれたとおりに 1 つだけ届く',
      corrupt: () => [{ checkpoint: '結果', value: { answers: ['text_not_found'], rows: [] } }],
    },
  ],
});

/* ---------- 書き手が決める ---------- */

const DECIDERS = {
  持ち主: owner,
  共同編集者: session('u-coeditor'),
  共同編集者になった本人: reviewer,
  共同編集者になった本人のトークン: token('u-reviewer'),
} as const;
const DECISIONS = ['一覧', '反映', '見送り', '別の形で直した', '読者として取り下げ'] as const;
interface Deciding {
  who: keyof typeof DECIDERS;
  action: (typeof DECISIONS)[number];
  visibility: 'public' | 'private';
  byAgent: boolean;
}

oracleProperty({
  id: 'peer-review-decision',
  owns: [
    'src/usecases/suggestions.ts#isOwn',
    'src/usecases/suggestions.ts#mayApply',
    'src/usecases/suggestions.ts#closeSuggestion',
    'src/usecases/suggestions.ts#applySuggestion',
    'src/usecases/suggestions.ts#listSuggestions',
    'src/usecases/suggestions.ts#withdrawReaderSuggestion',
  ],
  law: {
    statement:
      '頼まれた人が返した案は、書き手の一覧に出て、非公開のノートでも下書きに入れられる。返した本人は、あとで共同編集者になっても、AI から返した案でも、自分では決められず、公開中の版を読んだ人の取り下げの口（依頼を読めるかを確かめない）からも取り下げられない。トークンには、本人のものでも見せない。',
    authority: 'issue #235（反映するかは書き手が決める）',
    limits: '反映するときの照合は suggestion-order で確かめる。',
  },
  histories: (Object.keys(DECIDERS) as Deciding['who'][]).flatMap((who) =>
    DECISIONS.filter((action) => DECIDERS[who].kind === 'session' || action === '一覧').flatMap(
      (action) =>
        (['public', 'private'] as const).flatMap((visibility) =>
          [false, true].map((byAgent): Deciding => ({ who, action, visibility, byAgent })),
        ),
    ),
  ),
  label: ({ who, action, visibility, byAgent }) =>
    `${who}が${action} ${visibility}${byAgent ? ' AI から' : ''}`,
  model: ({ who, action }) => {
    if (DECIDERS[who].kind === 'token') return { answer: [], status: 'open' };
    if (action === '読者として取り下げ') return { answer: 'not_found', status: 'open' };
    const own = who === '共同編集者になった本人';
    if (action === '一覧') return { answer: [{ id: 's-1', own, state: 'ready' }], status: 'open' };
    if (own) return { answer: 'own_suggestion', status: 'open' };
    // 反映は、保存先が下書きと一緒に書く
    if (action === '反映') return { answer: 'applied', status: 'open' };
    return { answer: 'closed', status: action === '見送り' ? 'declined' : 'handled' };
  },
  driver: async ({ who, action, visibility, byAgent }, observe) => {
    const viewer: Viewer = DECIDERS[who];
    const content = {
      ...{ kind: 'text', original: 'をを', replacement: 'を' },
      target: { heading: null, paragraph: 'これをを使う', start: 2 },
    } as SuggestionContent;
    const origin = { ...sent().origin, byAgent } as Suggestion['origin'];
    const w = world(
      { body: 'これをを使う', coEditors: ['u-coeditor', 'u-reviewer'] },
      [reviewBy('p-1')],
      [sent({ content, origin })],
    );
    // 公開中の版も読める人が、読者の口を使えるように、公開してある
    Object.assign(w.current, { visibility, publishedRevision: 1 });
    Object.assign(w.deps.notes, {
      update: async (_: string, decide: (note: unknown) => { kind: string; update?: object }) => {
        const decision = decide({ ...w.current });
        return { decision, draft: { ...w.current, id: NOTE, updatedAt: NOW } };
      },
    });
    const run = async () => {
      if (action === '一覧') {
        const list = await listSuggestions(w.deps, viewer, NOTE, { withClosed: true });
        return list?.suggestions.map(({ suggestion: { id }, own, state }) => ({ id, own, state }));
      }
      if (viewer.kind !== 'session') throw new Error('契約の認証が断る');
      if (action === '読者として取り下げ') {
        return (await withdrawReaderSuggestion(w.deps, viewer, NOTE, 's-1')).kind;
      }
      if (action === '反映') return (await applySuggestion(w.deps, viewer, NOTE, 's-1', 5)).kind;
      const outcome = action === '見送り' ? 'declined' : 'handled';
      return (await closeSuggestion(w.deps, viewer, NOTE, 's-1', { outcome, reply: null })).kind;
    };
    try {
      const answer = await run();
      observe('結果', { answer, status: w.suggestions[0]?.status });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('結果', '返した本人のほかの書き手が決める', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '共同編集者になった本人が、自分の案を反映する',
      history: { enumerated: '共同編集者になった本人が反映 public' },
      law: '返した本人のほかの書き手が決める',
      corrupt: () => [{ checkpoint: '結果', value: { answer: 'applied', status: 'open' } }],
    },
    {
      name: '非公開のノートで反映を断る',
      history: { enumerated: '持ち主が反映 private' },
      law: '返した本人のほかの書き手が決める',
      corrupt: () => [{ checkpoint: '結果', value: { answer: 'private_note', status: 'open' } }],
    },
  ],
});

/* ---------- 預かる数 ---------- */

const SIDES = {
  書き手の_AI: {
    kind: 'token',
    userId: 'u-owner',
    tokenId: 't-1',
    tokenName: 'AI',
    baseVersion: 0,
  },
  編集画面のレビュー: { kind: 'review', userId: 'u-owner', agent: 'codex', baseVersion: 0 },
  読者: { kind: 'reader', userId: 'u-reader', displayName: '読者', revision: 1 },
  ほかの頼まれた人: {
    ...{ kind: 'peer', userId: 'u-another', displayName: 'u-another', reviewId: 'p-2' },
    ...{ baseVersion: 5, byAgent: false },
  },
} as const satisfies Record<string, Suggestion['origin']>;

oracleProperty({
  id: 'peer-review-limit',
  owns: ['src/usecases/peer-reviews.ts#suggestOnManuscript', 'src/domain/suggestion.ts#sideOf'],
  law: {
    statement:
      '頼まれた人の開いている案は、1 つのノートで合わせて 100 件まで預かる。読者や書き手の AI の案がいくつあっても、閉じた案がいくつあっても、数に入れない。',
    authority: 'issue #235 と、OPEN_SUGGESTIONS_MAX の決まり',
    limits: '上限の前後 1 件ずつ。',
  },
  histories: (Object.keys(SIDES) as (keyof typeof SIDES)[]).flatMap((side) =>
    [99, 100, 101].flatMap((count) => [true, false].map((open) => ({ side, count, open }))),
  ),
  label: ({ side, count, open }) => `${side}の${open ? '開いている' : '閉じた'}案が${count}件`,
  model: ({ side, count, open }) =>
    side === 'ほかの頼まれた人' && open && count >= 100 ? 'too_many' : 'saved',
  driver: async ({ side, count, open }, observe) => {
    const waiting = Array.from({ length: count }, (_, i) =>
      sent({
        id: `o-${i}`,
        origin: SIDES[side],
        reason: `${i}`,
        status: open ? 'open' : 'handled',
      }),
    );
    const w = world({}, [reviewBy('p-1')], waiting);
    try {
      observe('答え', (await suggestOnManuscript(w.deps, reviewer, 'p-1', COMMENT)).kind);
    } catch (error) {
      observe('答え', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('答え', '頼まれた人の分だけを数える', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '読者の案でいっぱいになる',
      history: { enumerated: '読者の開いている案が100件' },
      law: '頼まれた人の分だけを数える',
      corrupt: () => [{ checkpoint: '答え', value: 'too_many' }],
    },
  ],
});
