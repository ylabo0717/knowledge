import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { BodyRange } from '../domain/markup.js';
import type { NoteDraft, SessionViewer, Visibility } from '../domain/note.js';
import type { Review } from '../domain/review.js';
import type {
  ReviewAgent,
  Suggestion,
  SuggestionContent,
  SuggestionStatus,
} from '../domain/suggestion.js';
import type {
  NoteForSuggestion,
  NoteRepository,
  ReviewRepository,
  SuggestionRepository,
} from '../ports/index.js';
import { textOf } from '../verification/line-body.js';
import {
  authorizeReview,
  cancelReview,
  finishReview,
  latestReview,
  type ReviewItem,
  type ReviewResult,
  readManuscript,
  startReview,
} from './reviews.js';

/** 編集画面から頼んだレビュー。案を足したあとの決め方は suggestions.oracle.test.ts が確かめる */

const START = new Date('2027-01-01T10:00:00+09:00');
const MINUTE = 60_000;
const NOTE = 'n-1';
/** 読めないノート。ここへの関係の案は、数に入れない */
const HIDDEN = 'n-hidden';
/** これが入った本文は、変換しきれないことにする */
const COMPLEX = '複雑';

const session = (userId: string, role: SessionViewer['role'] = 'member'): SessionViewer => ({
  kind: 'session',
  userId,
  role,
});
const owner = session('u-1');
const coEditor = session('u-2');

/** 1 つのノートと、その依頼と案だけを持つ保存先。約束は packages/adapters の共通テストと同じ */
function world(
  note: Partial<Pick<NoteForSuggestion, 'visibility' | 'deletedAt'>> & { body?: string } = {},
  suggestions: Suggestion[] = [],
) {
  let count = 0;
  const clock = { at: START };
  const { body = 'これをを使う', ...row } = note;
  const current = {
    ownerId: 'u-1',
    coEditors: [{ id: 'u-2' }],
    readers: [{ id: 'u-4' }],
    visibility: 'public' as Visibility,
    deletedAt: null as Date | null,
    body,
    version: 5,
    /** 完全に消した */
    purged: false,
    ...row,
  };
  const disabled = new Set<string>();
  const rows: { review: Review; body: string | null; secret: string }[] = [];
  /** 行をロックする直前に 1 回だけ割り込むこと */
  let interruption: (() => Promise<void>) | null = null;
  const locked = async () => {
    const run = interruption;
    interruption = null;
    await run?.();
    return current.purged ? null : ({ ...current } as unknown as NoteForSuggestion);
  };
  const draft = () => (current.purged ? null : ({ ...current, id: NOTE } as unknown as NoteDraft));
  const open = () => suggestions.filter(({ status }) => status === 'open');
  const end = (row: (typeof rows)[number], state: Review['state']) => {
    row.review = { ...row.review, state };
    row.body = null;
  };
  const reviews: ReviewRepository = {
    start: async (_, decide) => {
      const decided = decide(await locked());
      if ('kind' in decided) return decided;
      const { body, ...rest } = decided;
      for (const row of rows) {
        const { requesterId, state } = row.review;
        if (requesterId === decided.requesterId && state.kind === 'running') {
          end(row, { kind: 'canceled', at: decided.createdAt });
        }
      }
      const review: Review = { ...rest, noteId: NOTE, state: { kind: 'running' } };
      const secret = `secret-${review.id}`;
      rows.push({ review, body, secret });
      return { review, secret };
    },
    findLatest: async (_, requesterId) =>
      rows.findLast(({ review }) => review.requesterId === requesterId)?.review ?? null,
    cancel: async (_, requesterId, id, at) => {
      const row = rows.find(({ review }) => review.id === id && review.requesterId === requesterId);
      if (row?.review.state.kind === 'running' && at < row.review.expiresAt) {
        end(row, { kind: 'canceled', at });
      }
      return row?.review ?? null;
    },
    findBySecret: async (secret) => {
      const row = rows.find((r) => r.secret === secret);
      if (row === undefined) return null;
      const { review, body } = row;
      return { review, body, requesterDisabled: disabled.has(review.requesterId) };
    },
    finish: async ({ id }, contents, decide) => {
      const note = await locked();
      const row = rows.find(({ review }) => review.id === id);
      const same = contents.map((content) =>
        suggestions.filter((s) => JSON.stringify(s.content) === JSON.stringify(content)),
      );
      const decided = decide({ note, review: row?.review ?? null, same, open: open() });
      if ('kind' in decided) return decided;
      if (row?.review.state.kind !== 'running') throw new Error('終わった依頼を終えた');
      for (const { sender, ...suggestion } of decided.suggestions) {
        if (sender.kind !== 'review') throw new Error('レビューのほかの案を足した');
        suggestions.push({ ...OPEN, ...suggestion, origin: sender });
      }
      end(row, decided.state);
      return row.review;
    },
    deleteExpired: async () => 0,
    removeAll: async () => {},
  };
  const deps = {
    notes: {
      findDraft: async () => draft(),
      findDraftHead: async () => draft(),
      findSummaries: async (ids: string[]) =>
        ids.filter((id) => id !== HIDDEN).map((id) => ({ id })),
    } as unknown as NoteRepository,
    reviews,
    suggestions: { listOpen: async () => open() } as unknown as SuggestionRepository,
    ids: { newId: () => `new-${++count}` },
    clock: { now: () => clock.at },
    markdown: {
      textBlocks: async (body: string) => (body.includes(COMPLEX) ? null : textOf(body)),
    } as unknown as Parameters<typeof startReview>[0]['markdown'],
  };
  const start = (viewer: SessionViewer, scope: BodyRange | null = null, version?: number) =>
    startReview(deps, viewer, NOTE, version ?? current.version, {
      agent: 'claude_code',
      focus: ['typo'],
      instruction: '敬体にそろえる',
      scope,
    });
  /** 秘密の値で、依頼に使う。認められなければ、その答え */
  const use = async <T>(
    secret: string,
    id: string,
    run: (
      grant: Extract<Awaited<ReturnType<typeof authorizeReview>>, { kind: 'granted' }>['grant'],
    ) => T,
  ) => {
    const found = await authorizeReview(deps, secret, id);
    return found.kind === 'granted' ? run(found.grant) : found;
  };
  return {
    deps,
    clock,
    current,
    disabled,
    rows,
    suggestions,
    start,
    read: (secret: string, id: string) =>
      use(secret, id, async (grant) => readManuscript(deps, grant)),
    post: (secret: string, id: string, result: ReviewResult) =>
      use(secret, id, (grant) => finishReview(deps, grant, result)),
    interrupt: (run: () => Promise<void>) => {
      interruption = run;
    },
  };
}

const OPEN = {
  noteId: NOTE,
  status: 'open',
  closedBy: null,
  closedAt: null,
  reply: null,
  appliedVersion: null,
} as const;

const item = (over: Partial<ReviewItem> = {}): ReviewItem => ({
  original: 'をを',
  replacement: 'を',
  reason: '重なっている',
  category: 'typo',
  priority: 'low',
  evidence: null,
  ...over,
});
const reviewed = (...items: ReviewItem[]): ReviewResult => ({ kind: 'reviewed', items });
const lf = (text: string) => text.replaceAll('\r\n', '\n');

/* ---------- 選んだ範囲の外を直さない ---------- */

/** 範囲の外にも中にも同じ文があり、行の改め方が混ざる本文。「題」は見出しにも段落にもある */
const SCOPED = '# 題\n\nをを、をを\r\n\r\n`をを`\n題。、';
/** 1 つの段落にしかない文、見出しを別にすれば同じ段落、番号になる文など */
const ORIGINALS = [
  'をを',
  'を',
  '、',
  '、を',
  '題',
  '題。',
  'をを\n\n`',
  'ない',
  '`',
  ' ',
  null,
] as const;

interface Confined {
  start: number;
  end: number;
  original: string | null;
}
const length = lf(SCOPED).length;

/** LF で数えた位置の、原文の添字 */
const rawIndex = (body: string, position: number) => {
  let index = 0;
  for (let seen = 0; seen < position; seen++) index += body.startsWith('\r\n', index) ? 2 : 1;
  return index;
};
const placesIn = (text: string, part: string) =>
  [...text].flatMap((_, i) => (text.startsWith(part, i) ? [i] : []));

oracleProperty({
  id: 'review-confinement',
  owns: [
    'src/usecases/reviews.ts#finishReview',
    'src/usecases/reviews.ts#place',
    'src/usecases/suggestion-drafting.ts#remarkOf',
    'src/usecases/suggestion-drafting.ts#textOf',
  ],
  law: {
    statement:
      '指摘は、頼んだ範囲の中の文だけを指す。範囲の外にしかない文や、範囲の端で切れた文への指摘は、同じ文がほかにあっても出さずに数える。範囲の中に 1 か所だけあって文字だけを替えられるものは、その所を指す修正提案にし、2 か所以上あるか替えられないものは、どこかを推測せずに読むだけの指摘にする。',
    authority: 'issue #503（選んだ範囲だけを見てもらう）',
    limits:
      '4 つの段落と見出しのある本文 1 つの、空でないすべての範囲と、11 種類の文。段落の読み取りは packages/adapters の例で確かめる。',
  },
  histories: Array.from({ length }, (_, start) =>
    Array.from({ length: length - start }, (_, n) =>
      ORIGINALS.map((original): Confined => ({ start, end: start + n + 1, original })),
    ),
  )
    .flat(2)
    .filter(({ start, end }) => lf(SCOPED).slice(start, end).trim() !== ''),
  label: ({ start, end, original }) => `${start}〜${end} の ${JSON.stringify(original)}`,
  model: ({ start, end, original }) => {
    const inside = lf(SCOPED).slice(start, end);
    const quote = original?.trim() ? original : null;
    const remark = { suggested: 1, refused: 0, kind: 'remark', original: quote, at: null };
    if (quote === null) return remark;
    const [place, another] = placesIn(inside, quote);
    if (place === undefined) {
      return { suggested: 0, refused: 1, kind: null, original: null, at: null };
    }
    if (another !== undefined || quote.includes('\n')) return remark;
    const at = start + place;
    const line = lf(SCOPED).slice(0, at).lastIndexOf('\n') + 1;
    const written = lf(SCOPED).slice(line).split('\n')[0] ?? '';
    if (/[#`]/.test(written)) return remark;
    return { ...remark, kind: 'text', at: rawIndex(SCOPED, at) };
  },
  driver: async ({ start, end, original }, observe) => {
    const { start: ask, post, suggestions } = world({ body: SCOPED });
    try {
      const asked = await ask(owner, { start, end });
      if (asked.kind !== 'started') return observe('案', asked.kind);
      const result = await post(
        asked.secret,
        asked.review.id,
        reviewed(item({ original, replacement: '直した' })),
      );
      if (result.kind !== 'finished') return observe('案', result.kind);
      const { state } = result.review;
      const [{ content } = { content: null }] = suggestions;
      const target = content?.kind === 'text' ? content.target : null;
      const paragraph =
        target &&
        textOf(SCOPED).blocks.find(
          ({ heading, range }) =>
            heading === target.heading && SCOPED.slice(range.start, range.end) === target.paragraph,
        );
      observe('案', {
        suggested: state.kind === 'done' ? state.suggested : null,
        refused: state.kind === 'done' ? state.refused : null,
        kind: content?.kind ?? null,
        original: content && content.kind !== 'relation' ? content.original : null,
        at: target && paragraph ? paragraph.range.start + target.start : null,
      });
    } catch (error) {
      observe('案', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('案', '範囲の中だけを指す', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '範囲の外の同じ文を直す',
      history: { enumerated: '5〜7 の "をを"' },
      law: '範囲の中だけを指す',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: { ...(o.value as object), at: 8 } })),
    },
  ],
});

/* ---------- 修正提案にするか、読むだけの指摘にするか ---------- */

const LONG = 'あ'.repeat(1001);
const PROPOSALS: Record<string, { item: Partial<ReviewItem>; body?: string; as: object | null }> = {
  替えられる文: { item: {}, as: { kind: 'text', original: 'をを', replacement: 'を' } },
  文の案がない: {
    item: { replacement: null },
    as: { kind: 'remark', original: 'をを', replacement: null },
  },
  同じ文: {
    item: { replacement: 'をを' },
    as: { kind: 'remark', original: 'をを', replacement: null },
  },
  消す: { item: { replacement: '' }, as: { kind: 'remark', original: 'をを', replacement: '' } },
  見えない字にする: {
    item: { replacement: '\u200b' },
    as: { kind: 'remark', original: 'をを', replacement: '\u200b' },
  },
  何行かにする: {
    item: { replacement: 'を\r\nを' },
    as: { kind: 'remark', original: 'をを', replacement: 'を\nを' },
  },
  番号にする: {
    item: { replacement: 'を#1' },
    as: { kind: 'remark', original: 'をを', replacement: 'を#1' },
  },
  向きを変える字を入れる: { item: { replacement: 'を\u202e' }, as: null },
  '1000 文字にする': {
    item: { replacement: 'あ'.repeat(1000) },
    as: { kind: 'text', original: 'をを', replacement: 'あ'.repeat(1000) },
  },
  '1001 文字にする': {
    item: { replacement: LONG },
    as: { kind: 'remark', original: 'をを', replacement: LONG },
  },
  '1001 文字を直す': {
    body: LONG,
    item: { original: LONG },
    as: { kind: 'remark', original: LONG, replacement: 'を' },
  },
  長すぎる段落の文: {
    body: `これをを使う${'あ'.repeat(10_000)}`,
    item: {},
    as: { kind: 'remark', original: 'をを', replacement: 'を' },
  },
  '見分けられない 2 つの段落の片方': {
    body: 'これをを使う\nこれをを使う',
    item: {},
    as: { kind: 'remark', original: 'をを', replacement: 'を' },
  },
  全体への意見: {
    item: { original: null, replacement: null },
    as: { kind: 'remark', original: null, replacement: null },
  },
  足す文: {
    item: { original: null, replacement: '足す\n文' },
    as: { kind: 'remark', original: null, replacement: '足す\n文' },
  },
  何も指さずに空にする: {
    item: { original: ' ', replacement: '' },
    as: { kind: 'remark', original: null, replacement: null },
  },
  CRLF_で書いた何行か: {
    body: 'これをを使う\r\nあれ',
    item: { original: '使う\r\nあれ' },
    as: { kind: 'remark', original: '使う\nあれ', replacement: 'を' },
  },
};

oracleProperty({
  id: 'review-proposal',
  owns: [
    'src/usecases/reviews.ts#place',
    'src/usecases/suggestion-drafting.ts#remarkOf',
    'src/usecases/suggestion-drafting.ts#textOf',
    'src/domain/suggestion.ts#isSuggestedText',
    'src/domain/suggestion.ts#hasDirectionMarks',
  ],
  law: {
    statement:
      '指摘は、いまの修正提案の登録と同じ決まりで 1 か所の文字だけを替えられるときに限り、下書きに入れられる修正提案にする。ほかは、書かれたとおりの文を読むだけの指摘として届け、捨てない。読んだとおりと違う文になる字が入った案だけは出さない。',
    authority: 'issue #503（下書きに入れられない指摘も捨てない）と、createSuggestion の決まり',
    limits: '17 種類の指摘。範囲との関係は review-confinement で確かめる。',
  },
  histories: Object.keys(PROPOSALS),
  label: (name) => name,
  model: (name) => PROPOSALS[name]?.as ?? null,
  driver: async (name, observe) => {
    const { body, item: over } = PROPOSALS[name] ?? { item: {} };
    const { start, post, suggestions } = world(body === undefined ? {} : { body });
    try {
      // 前後の段落まで含めた範囲でも、全文でも、分け方は同じ
      const asked = await start(owner, null);
      if (asked.kind !== 'started') return observe('案', asked.kind);
      await post(asked.secret, asked.review.id, reviewed(item(over)));
      const [{ content } = { content: null }] = suggestions;
      if (content?.kind !== 'text') return observe('案', content);
      const { target: _, ...text } = content;
      observe('案', text);
    } catch (error) {
      observe('案', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('案', '入れられるものだけを修正提案にする', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '番号になる文を下書きに入れられるようにする',
      history: { enumerated: '番号にする' },
      law: '入れられるものだけを修正提案にする',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), kind: 'text' } })),
    },
  ],
});

/* ---------- だれが使えるか ---------- */

/** 頼んだあと、秘密の値を使うまでに起きること */
const MEANWHILE = {
  何も起きない: () => {},
  非公開にした: ({ current }) => Object.assign(current, { visibility: 'private' }),
  ゴミ箱に入れた: ({ current }) => Object.assign(current, { deletedAt: START }),
  完全に消した: ({ current }) => Object.assign(current, { purged: true }),
  共同編集者を外した: ({ current }) => Object.assign(current, { coEditors: [] }),
  ほかの人に譲った: ({ current }) => Object.assign(current, { ownerId: 'u-9' }),
  頼んだ人を無効にした: ({ disabled }) => disabled.add('u-1').add('u-2'),
} satisfies Record<string, (w: ReturnType<typeof world>) => unknown>;
type Meanwhile = keyof typeof MEANWHILE;
interface Use {
  who: '持ち主' | '共同編集者';
  meanwhile: Meanwhile;
  secret: '渡した値' | '知らない値' | 'ほかの依頼の値';
  action: '原稿' | '結果' | '失敗';
  /** 秘密の値を確かめたあと、行をロックするまでに起きる */
  late: boolean;
}
const ACTIONS = {
  原稿: null,
  結果: reviewed(item()),
  失敗: { kind: 'failed', failure: 'usage_limit' },
} satisfies Record<Use['action'], ReviewResult | null>;

oracleProperty({
  id: 'review-grant',
  owns: [
    'src/usecases/reviews.ts#authorizeReview',
    'src/usecases/reviews.ts#readsDraft',
    'src/usecases/reviews.ts#readManuscript',
    'src/usecases/reviews.ts#finishReview',
  ],
  law: {
    statement:
      '秘密の値は、渡した依頼 1 つの原稿を読むことと、結果を届けることにだけ使える。頼んだ人が無効になったら使えず、ノートが消えたか、頼んだ人がその下書きを読めなくなったら、頼んだあとでも、案を足す直前でも、ないものとして断り、案を足さない。公開範囲は問わない。原稿には、頼んだ範囲の文のほかにノートのことを入れない。',
    authority: 'issue #503 と、親の issue #207 の「連携時の権限と送信範囲」',
    limits:
      '結果の直前の割り込みで、頼んだ人が無効になる場合は、原稿も案もその人にしか見えないので確かめ直さない。この値でほかの API を使えないことは apps/api で確かめる。',
  },
  histories: (['持ち主', '共同編集者'] as const).flatMap((who) =>
    (Object.keys(MEANWHILE) as Meanwhile[]).flatMap((meanwhile) =>
      (['渡した値', '知らない値', 'ほかの依頼の値'] as const).flatMap((secret) =>
        (['原稿', '結果', '失敗'] as const).flatMap((action) =>
          // 原稿は、確かめたあとに行を待たない
          (action === '原稿' ? [false] : [false, true]).map(
            (late): Use => ({ who, meanwhile, secret, action, late }),
          ),
        ),
      ),
    ),
  ),
  label: ({ who, meanwhile, secret, action, late }) =>
    `${who}の依頼の${action}を${secret}で（${late ? 'ロックの前に' : ''}${meanwhile}）`,
  model: ({ who, meanwhile, secret, action, late }) => {
    const refused = (answer: string) => ({ answer, added: 0, state: 'running' });
    if (secret === '知らない値') return refused('unauthorized');
    const unreadable =
      meanwhile === 'ゴミ箱に入れた' ||
      meanwhile === '完全に消した' ||
      (who === '共同編集者' && meanwhile === '共同編集者を外した') ||
      (who === '持ち主' && meanwhile === 'ほかの人に譲った');
    if (meanwhile === '頼んだ人を無効にした' && !late) return refused('unauthorized');
    if (secret === 'ほかの依頼の値' || unreadable) return refused('not_found');
    if (action === '原稿') {
      const manuscript = {
        agent: 'claude_code',
        focus: ['typo'],
        instruction: '敬体にそろえる',
        text: 'をを使',
      };
      return { ...refused('read'), manuscript };
    }
    return {
      answer: 'finished',
      added: action === '結果' ? 1 : 0,
      state: action === '結果' ? 'done' : 'failed',
    };
  },
  driver: async ({ who, meanwhile, secret, action, late }, observe) => {
    const w = world();
    try {
      const asked = await w.start(who === '持ち主' ? owner : coEditor, { start: 2, end: 5 });
      const other = await w.start(who === '持ち主' ? coEditor : owner);
      if (asked.kind !== 'started' || other.kind !== 'started') throw new Error('頼めない');
      const value = { 渡した値: asked.secret, 知らない値: 'x', ほかの依頼の値: other.secret };
      const change = () => void MEANWHILE[meanwhile](w);
      if (late) w.interrupt(async () => change());
      else change();
      const result = ACTIONS[action];
      const answer =
        result === null
          ? await w.read(value[secret], asked.review.id)
          : await w.post(value[secret], asked.review.id, result);
      observe('結果', {
        answer: answer.kind,
        added: w.suggestions.length,
        state: w.rows[0]?.review.state.kind,
        ...(answer.kind === 'read' && { manuscript: answer.manuscript }),
      });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('結果', 'その依頼にだけ使える', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '外れた共同編集者の依頼で案を足す',
      history: { enumerated: '共同編集者の依頼の結果を渡した値で（共同編集者を外した）' },
      law: 'その依頼にだけ使える',
      corrupt: () => [
        { checkpoint: '結果', value: { answer: 'finished', added: 1, state: 'done' } },
      ],
    },
  ],
});

const PEOPLE = {
  持ち主: owner,
  共同編集者: coEditor,
  読める人: session('u-4'),
  ほかの人: session('u-3'),
  管理者: session('u-5', 'admin'),
} as const;
interface Asking {
  who: keyof typeof PEOPLE;
  action: '頼む' | '様子を見る' | '取り消す';
  visibility: Visibility;
  trashed: boolean;
}

oracleProperty({
  id: 'review-access',
  owns: [
    'src/usecases/reviews.ts#startReview',
    'src/usecases/reviews.ts#latestReview',
    'src/usecases/reviews.ts#cancelReview',
    'src/usecases/reviews.ts#readsDraft',
  ],
  law: {
    statement:
      'レビューを頼めるのは、いま下書きを読める人（ゴミ箱に入れていないノートの持ち主と共同編集者）だけで、見られるのと取り消せるのは自分が頼んだものだけ。ほかの人には、管理者でも、公開範囲によらず、ノートがないものとして断る。',
    authority: 'issue #207 の「権限・データ保護・確認」',
    limits: 'トークンで頼めないことは、契約の認証で確かめる。',
  },
  histories: (Object.keys(PEOPLE) as Asking['who'][]).flatMap((who) =>
    (['頼む', '様子を見る', '取り消す'] as const).flatMap((action) =>
      (['public', 'restricted', 'private'] as const).flatMap((visibility) =>
        [false, true].map((trashed): Asking => ({ who, action, visibility, trashed })),
      ),
    ),
  ),
  label: ({ who, action, visibility, trashed }) =>
    `${who}が${action} ${visibility}${trashed ? ' ゴミ箱' : ''}`,
  model: ({ who, action, trashed }) => {
    const mine = who === '持ち主';
    if ((!mine && who !== '共同編集者') || trashed) {
      return { answer: 'not_found', states: ['running'] };
    }
    if (action === '頼む') {
      return {
        answer: 'started',
        states: mine ? ['canceled', 'running'] : ['running', 'running'],
      };
    }
    if (action === '様子を見る') return { answer: mine ? 'new-1' : null, states: ['running'] };
    return { answer: mine ? 'new-1' : 'not_found', states: [mine ? 'canceled' : 'running'] };
  },
  driver: async ({ who, action, visibility, trashed }, observe) => {
    const viewer = PEOPLE[who];
    const { deps, current, rows, start } = world({ visibility });
    try {
      // 持ち主が頼んである
      await start(owner);
      if (trashed) current.deletedAt = START;
      const run = async () => {
        if (action === '頼む') return (await start(viewer)).kind;
        if (action === '取り消す') {
          return (await cancelReview(deps, viewer, NOTE, 'new-1'))?.id ?? 'not_found';
        }
        const seen = await latestReview(deps, viewer, NOTE);
        return seen.kind === 'found' ? (seen.review?.id ?? null) : seen.kind;
      };
      const answer = await run();
      observe('結果', { answer, states: rows.map(({ review }) => review.state.kind) });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('結果', '書き手が自分の分だけ', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'ほかの書き手の依頼を取り消す',
      history: { enumerated: '共同編集者が取り消す public' },
      law: '書き手が自分の分だけ',
      corrupt: () => [{ checkpoint: '結果', value: { answer: 'new-1', states: ['canceled'] } }],
    },
  ],
});

/* ---------- 頼むときの確かめ ---------- */

interface StartCase {
  scope: BodyRange | null;
  body: string;
  version:
    | 'いま'
    | '前'
    | '読んだあとに進んだ'
    | '読んだあとに進んで、消えた'
    | '読んだあとに消えた';
  /** ほかに開いている案の数と、それを出した側 */
  open: number;
  from: 'token' | 'review' | 'reader' | 'hidden';
}
const starting: StartCase = {
  scope: null,
  body: 'これをを使う',
  version: 'いま',
  open: 0,
  from: 'token',
};
const MAX = 100;
const ORIGINS = {
  token: { kind: 'token', userId: 'u-1', tokenId: 't-1', tokenName: 'AI', baseVersion: 0 },
  review: { kind: 'review', userId: 'u-2', agent: 'codex', baseVersion: 0 },
  reader: { kind: 'reader', userId: 'u-4', displayName: '読者', disabled: false, revision: 1 },
} as const satisfies Record<string, Suggestion['origin']>;
const PLACE = { heading: null, evidence: '文' };
const HIDDEN_RELATION: SuggestionContent = {
  kind: 'relation',
  relation: {
    kind: 'supplements',
    condition: null,
    source: PLACE,
    target: { ...PLACE, noteId: HIDDEN, revision: 1 },
  },
};
const others = (length: number, from: StartCase['from']): Suggestion[] =>
  Array.from({ length }, (_, i) => ({
    ...OPEN,
    ...item(),
    id: `o-${i}`,
    content:
      from === 'hidden' ? HIDDEN_RELATION : { kind: 'remark', original: `${i}`, replacement: null },
    origin: ORIGINS[from === 'hidden' ? 'token' : from],
    createdAt: START,
  }));

oracleProperty({
  id: 'review-start',
  owns: ['src/usecases/reviews.ts#startReview', 'src/usecases/reviews.ts#fromAi'],
  law: {
    statement:
      'レビューは、見ている下書きがいまの版で、結果を案にできるときだけ頼める。範囲が正しくないか、段落を読み取れないか、書き手の AI の案がもう上限まであれば、どこにも送る前に断る。版が違えば、いまの下書きを返す。頼めたら、そのときの本文と範囲を写し、15 分だけ待つ。下書きは変えない。',
    authority: 'issue #503（頼む前に分かる失敗で、AI の使用量を使わせない）',
    limits: '範囲の決まりは review-scope で確かめる。',
  },
  histories: [
    ...(
      [
        'いま',
        '前',
        '読んだあとに進んだ',
        '読んだあとに進んで、消えた',
        '読んだあとに消えた',
      ] as const
    ).flatMap((version) =>
      [null, { start: 2, end: 4 }, { start: 2, end: 99 }].flatMap((scope) =>
        ['これをを使う', COMPLEX].map((body): StartCase => ({ ...starting, version, scope, body })),
      ),
    ),
    ...(['token', 'review', 'reader', 'hidden'] as const).flatMap((from) =>
      [MAX - 1, MAX].map((open): StartCase => ({ ...starting, from, open })),
    ),
  ],
  label: ({ version, scope, body, open, from }) =>
    `${version}の版の ${body} の${scope ? `${scope.start}〜${scope.end}` : '全文'} ほかに${from}の${open}件`,
  model: ({ version, scope, body, open, from }) => {
    const refused = (answer: string, now: number | null = null) => ({
      answer,
      current: now,
      saved: null,
    });
    if (version === '前') return refused('conflict', 5);
    if (scope !== null && scope.end > body.length) return refused('scope_invalid');
    if (body === COMPLEX) return refused(scope === null ? 'too_complex' : 'scope_invalid');
    if (open >= MAX && (from === 'token' || from === 'review')) return refused('too_many');
    if (version === '読んだあとに進んだ') return refused('conflict', 6);
    if (version !== 'いま') return refused('not_found');
    return {
      answer: 'started',
      current: null,
      saved: {
        review: {
          id: 'new-1',
          noteId: NOTE,
          requesterId: 'u-1',
          agent: 'claude_code',
          focus: ['typo'],
          instruction: '敬体にそろえる',
          baseVersion: 5,
          scope,
          createdAt: START.toISOString(),
          expiresAt: new Date(START.getTime() + 15 * MINUTE).toISOString(),
          state: { kind: 'running' },
        },
        body,
      },
    };
  },
  driver: async ({ version, scope, body, open, from }, observe) => {
    const { deps, current, rows, start, interrupt } = world({ body }, others(open, from));
    interrupt(async () => {
      if (version === '読んだあとに進んだ' || version === '読んだあとに進んで、消えた') {
        current.version += 1;
      }
      if (version === '読んだあとに消えた') current.purged = true;
      if (version === '読んだあとに進んで、消えた') deps.notes.findDraft = async () => null;
    });
    try {
      const answer = await start(owner, scope, version === '前' ? 4 : 5);
      const row = rows[0];
      const same = answer.kind !== 'started' || answer.secret === row?.secret;
      observe('結果', {
        answer: same ? answer.kind : 'ほかの秘密の値',
        current: answer.kind === 'conflict' ? answer.current.version : null,
        saved: row ? JSON.parse(JSON.stringify({ review: row.review, body: row.body })) : null,
      });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('結果', '案にできるときだけ頼む', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '上限まであるのに頼む',
      history: { enumerated: 'いまの版の これをを使う の全文 ほかにreviewの100件' },
      law: '案にできるときだけ頼む',
      corrupt: () => [
        { checkpoint: '結果', value: { answer: 'started', current: null, saved: null } },
      ],
    },
  ],
});

/* ---------- 起こりうる順番 ---------- */

const ACTS = [
  '頼む',
  '最初を取り消す',
  '最後を取り消す',
  '最初の原稿を読む',
  '最後の原稿を読む',
  '最初の結果を届ける',
  '最後の結果を届ける',
  '最後の失敗を届ける',
  '期限が切れる',
  '下書きを書く',
] as const;
type Act = (typeof ACTS)[number];
/** during は、run が行をロックする直前に割り込むこと */
interface Step {
  run: Act;
  during?: Act;
}
const steps: Step[] = [
  ...ACTS.map((run) => ({ run })),
  ...(['頼む', '最後の結果を届ける', '最後の失敗を届ける'] as const).flatMap((run) =>
    ACTS.filter((during) => !during.includes('原稿')).map((during): Step => ({ run, during })),
  ),
];
const orders: Step[][] = [
  ...steps.map((a) => [a]),
  ...steps.flatMap((a) => steps.map((b) => [a, b])),
  ...ACTS.flatMap((a) =>
    ACTS.flatMap((b) => ACTS.map((c) => [{ run: a }, { run: b }, { run: c }])),
  ),
];

interface State {
  /** 依頼ごとの、いまの状態 */
  reviews: string[];
  version: number;
  /** 届いた結果ごとに 1 件ずつ増える案の数 */
  added: number;
}

/** 1 つの操作で、答えと残るもの。約束を、手順ではなく状態の言葉で書いたもの */
function stepOf(state: State, { run, during }: Step): { state: State; answers: string[] } {
  const which = run.startsWith('最初') ? 0 : state.reviews.length - 1;
  const at = state.reviews[which] ?? 'なし';
  const ended = { done: 'done', failed: 'failed' }[at];
  const closed = at === 'canceled' || at === 'expired';
  const posts = run.endsWith('を届ける');
  // 結果がもう届いたか、受け取れない依頼なら、行を待たずに答える
  const waits = run === '頼む' || (posts && at === 'running');
  const between =
    during !== undefined && waits ? stepOf(state, { run: during }) : { state, answers: [] };
  const now = between.state;
  const say = (answer: string, next = now) => ({
    state: next,
    answers: [...between.answers, answer],
  });
  const becomes = (kind: string): State => ({
    ...now,
    reviews: now.reviews.with(which, kind),
  });
  if (run === '下書きを書く') return say('ok', { ...now, version: now.version + 1 });
  if (run === '期限が切れる') {
    return say('ok', {
      ...now,
      reviews: now.reviews.map((kind) => (kind === 'running' ? 'expired' : kind)),
    });
  }
  if (run === '頼む') {
    if (now.version !== state.version) return say('conflict');
    const left = now.reviews.map((kind) =>
      kind === 'running' || kind === 'expired' ? 'canceled' : kind,
    );
    return say('started', { ...now, reviews: [...left, 'running'] });
  }
  if (run.endsWith('を取り消す')) {
    return at === 'running' ? say('canceled', becomes('canceled')) : say(at);
  }
  if (run.endsWith('の原稿を読む')) return say(at === 'running' ? 'read' : 'closed');
  if (ended !== undefined) return say(ended);
  if (closed) return say('closed');
  // 行を待つ間に決まったことが勝つ
  const met = now.reviews[which] ?? 'なし';
  // 期限は、届いたときに切れていなければよい
  if (met !== 'running' && met !== 'expired')
    return say(met === 'done' || met === 'failed' ? met : 'closed');
  return run.includes('失敗')
    ? say('failed', becomes('failed'))
    : say('done', { ...becomes('done'), added: now.added + 1 });
}

oracleProperty({
  id: 'review-order',
  owns: [
    'src/usecases/reviews.ts#startReview',
    'src/usecases/reviews.ts#cancelReview',
    'src/usecases/reviews.ts#readManuscript',
    'src/usecases/reviews.ts#finishReview',
    'src/usecases/reviews.ts#answerOf',
    'src/domain/review.ts#reviewStateAt',
  ],
  law: {
    statement:
      '頼む・頼み直す・取り消す・結果と失敗を届ける・期限切れがどの順に起きても、行を待つ間に割り込んでも、依頼の終わり方は 1 つだけで、動いている依頼は 1 人に 1 つまで。案は、受け付けた結果の分だけ 1 回増え、取り消した依頼か、期限が切れてから届いた結果では増えない。期限の前に届いた結果は、行を待つ間に期限が切れても受け取る。届いた結果の送り直しは、中身が違っても、先の結果をそのまま返す。本文の写しは、動いている間だけ持つ。',
    authority: 'issue #503 と、CLAUDE.md の「書き込みの原則」',
    limits:
      '頼んだあとの 3 手までで、割り込みは 2 手までの順番に、1 手に 1 つまで。同じトランザクションで書くことと行のロックは、保存先の共通テストで確かめる。期限が切れた依頼の写しは、ジョブが消すまで残る。',
  },
  histories: orders,
  label: (list) =>
    list.map(({ run, during }) => (during ? `${run}（間に${during}）` : run)).join('→'),
  model: (list) => {
    let state: State = { reviews: ['running'], version: 5, added: 0 };
    const answers: string[] = [];
    for (const step of list) {
      const next = stepOf(state, step);
      state = next.state;
      answers.push(...next.answers);
    }
    const copies = state.reviews.map((kind) => kind === 'running' || kind === 'expired');
    return { answers, reviews: state.reviews, copies, added: state.added };
  },
  driver: async (list, observe) => {
    const w = world();
    const answers: string[] = [];
    const ask = async () => (await w.start(owner)).kind;
    const operate = async (run: Act): Promise<string> => {
      const row = run.startsWith('最初') ? w.rows[0] : w.rows.at(-1);
      if (row === undefined) return 'なし';
      const { secret, review } = row;
      switch (run) {
        case '頼む':
          return ask();
        case '最初を取り消す':
        case '最後を取り消す':
          return (await cancelReview(w.deps, owner, NOTE, review.id))?.state.kind ?? 'なし';
        case '最初の原稿を読む':
        case '最後の原稿を読む':
          return (await w.read(secret, review.id)).kind;
        case '期限が切れる':
          w.clock.at = new Date(w.clock.at.getTime() + 15 * MINUTE);
          return 'ok';
        case '下書きを書く':
          w.current.version += 1;
          return 'ok';
        default: {
          // 送り直しの中身が先の結果と違っても、先のものを返す
          const result: ReviewResult =
            run === '最後の失敗を届ける'
              ? { kind: 'failed', failure: 'timed_out' }
              : reviewed(item({ original: null, reason: `${answers.length}` }));
          const answer = await w.post(secret, review.id, result);
          if (answer.kind !== 'finished') return answer.kind;
          const saved = w.rows.find((r) => r.review.id === review.id)?.review;
          const same = JSON.stringify(answer.review) === JSON.stringify(saved);
          return same ? answer.review.state.kind : '残っているものと違う依頼';
        }
      }
    };
    try {
      await ask();
      for (const { run, during } of list) {
        if (during !== undefined) {
          w.interrupt(async () => {
            answers.push(await operate(during));
          });
        }
        answers.push(await operate(run));
        w.interrupt(async () => {});
      }
      const seen = (review: Review) =>
        review.state.kind === 'running' && w.clock.at >= review.expiresAt
          ? 'expired'
          : review.state.kind;
      observe('結果', {
        answers,
        reviews: w.rows.map(({ review }) => seen(review)),
        copies: w.rows.map(({ body }) => body !== null),
        added: w.suggestions.length,
      });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('結果', '終わり方は 1 つで、案は 1 回だけ増える', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '取り消した依頼の結果で案を足す',
      history: { enumerated: '最後の結果を届ける（間に最後を取り消す）' },
      law: '終わり方は 1 つで、案は 1 回だけ増える',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: { ...(o.value as object), added: 1 } })),
    },
  ],
});

/* ---------- 重なりと数の上限 ---------- */

/** 前からある、届く指摘と同じ中身の案 */
interface Existing {
  from: '同じ依頼先' | 'ほかの依頼先' | 'ほかの人' | 'トークン';
  status: Exclude<SuggestionStatus, 'withdrawn'>;
  sameReason: boolean;
}
interface Registration {
  kind: 'text' | 'remark';
  existing: Existing | null;
  /** 同じ指摘を 2 回、続けて並べる */
  twice: boolean;
  open: number;
  from: StartCase['from'];
}
const registration: Registration = {
  kind: 'text',
  existing: null,
  twice: false,
  open: 0,
  from: 'token',
};
const SENDERS = {
  同じ依頼先: { kind: 'review', userId: 'u-1', agent: 'claude_code', baseVersion: 1 },
  ほかの依頼先: { kind: 'review', userId: 'u-1', agent: 'codex', baseVersion: 1 },
  ほかの人: { kind: 'review', userId: 'u-2', agent: 'claude_code', baseVersion: 1 },
  トークン: { kind: 'token', userId: 'u-1', tokenId: 't-1', tokenName: 'AI', baseVersion: 1 },
} as const satisfies Record<Existing['from'], Suggestion['origin'] & { agent?: ReviewAgent }>;

oracleProperty({
  id: 'review-registration',
  owns: ['src/usecases/reviews.ts#finishReview', 'src/usecases/reviews.ts#fromAi'],
  law: {
    statement:
      '同じ人が同じ AI に頼んで出た同じ案は、どう決めたあとでも重ねない。読むだけの指摘は、理由も同じなら同じとみなす。書き手の AI の案は、トークンのものと合わせて 1 つのノートに 100 件までで、読者の案と、読めない相手との関係の案は数えない。一覧に出したものと出さなかったものの数を足すと、届いた指摘の数になる。',
    authority: 'issue #503 と、issue #207 の「提案の登録」',
    limits: '届く指摘は 3 種類まで。',
  },
  histories: [
    ...(['text', 'remark'] as const).flatMap((kind) =>
      (Object.keys(SENDERS) as Existing['from'][]).flatMap((from) =>
        (['open', 'applied', 'declined', 'handled'] as const).flatMap((status) =>
          [true, false].flatMap((sameReason) =>
            [true, false].map(
              (twice): Registration => ({
                ...registration,
                kind,
                twice,
                existing: { from, status, sameReason },
              }),
            ),
          ),
        ),
      ),
    ),
    ...(['token', 'review', 'reader', 'hidden'] as const).flatMap((from) =>
      // 頼んだときは空きがあっても、届くまでに埋まっていることがある
      [MAX - 3, MAX - 2, MAX - 1, MAX].flatMap((open) =>
        [true, false].map((twice): Registration => ({ ...registration, from, open, twice })),
      ),
    ),
    {
      ...registration,
      existing: { from: '同じ依頼先', status: 'open', sameReason: true },
      open: MAX - 1,
    },
  ],
  label: ({ kind, existing, twice, open, from }) =>
    `${kind}${twice ? ' を 2 回' : ''}${existing ? ` 同じ案が${existing.from}の${existing.status}${existing.sameReason ? '' : '（理由は違う）'}` : ''} ほかに${from}の${open}件`,
  model: ({ kind, existing, twice, open, from }) => {
    const known =
      existing?.from === '同じ依頼先' && (kind === 'text' || existing.sameReason)
        ? existing.status
        : null;
    const counted = from === 'token' || from === 'review' ? open : 0;
    const room = MAX - counted - Number(existing?.status === 'open');
    // 増えるのは、ほかの指摘と、まだなければ同じ案。2 回並んでいても 1 件で、残りの数まで
    const fresh = known === null ? 2 : 1;
    const added = Math.max(0, Math.min(room, fresh));
    const suggested = added + Number(known === 'open');
    return { added, suggested, refused: 2 + Number(twice) - suggested };
  },
  driver: async ({ kind, existing, twice, open, from }, observe) => {
    const sent = item(kind === 'remark' ? { original: null, replacement: null } : {});
    const content: SuggestionContent =
      kind === 'text'
        ? {
            kind,
            target: { heading: null, paragraph: 'これをを使う', start: 2 },
            original: 'をを',
            replacement: 'を',
          }
        : { kind, original: null, replacement: null };
    const w = world();
    try {
      const asked = await w.start(owner);
      if (asked.kind !== 'started') return observe('登録', asked.kind);
      w.suggestions.push(...others(open, from));
      if (existing !== null) {
        const reason = existing.sameReason ? sent.reason : '別の理由';
        w.suggestions.push({
          ...OPEN,
          ...item({ reason }),
          id: 's-1',
          content,
          origin: SENDERS[existing.from],
          status: existing.status,
          createdAt: START,
        });
      }
      const before = w.suggestions.length;
      const other = item({ original: '使う', replacement: null, reason: 'ほか' });
      const items = twice ? [sent, sent, other] : [sent, other];
      const result = await w.post(asked.secret, asked.review.id, reviewed(...items));
      if (result.kind !== 'finished' || result.review.state.kind !== 'done') {
        return observe('登録', result.kind);
      }
      const { suggested, refused } = result.review.state;
      const added = w.suggestions.slice(before);
      observe('登録', { added: added.length, suggested, refused });
      observe(
        '足した案',
        added.map(({ content: _, ...rest }) => JSON.parse(JSON.stringify(rest))),
      );
    } catch (error) {
      observe('登録', String(error));
    }
  },
  check: (_, trace, expected) => {
    const rows = (trace[1]?.value ?? []) as { id: string; reason: string }[];
    const owed = rows.map(({ reason }, i) => ({
      ...OPEN,
      id: `new-${i + 2}`,
      reason,
      category: 'typo',
      priority: 'low',
      evidence: null,
      origin: { kind: 'review', userId: 'u-1', agent: 'claude_code', baseVersion: 5 },
      createdAt: START.toISOString(),
    }));
    return (
      differs('登録', '重ねず、上限まで', trace[0]?.value, expected) ??
      differs('足した案', '頼んだ人と AI の案にする', rows, owed) ??
      pass
    );
  },
  calibrations: [
    {
      name: '見送った案をまた出す',
      history: { enumerated: 'text 同じ案が同じ依頼先のdeclined ほかにtokenの0件' },
      law: '重ねず、上限まで',
      corrupt: (trace) =>
        trace.map((o, i) =>
          i === 0 ? { ...o, value: { added: 2, suggested: 2, refused: 0 } } : o,
        ),
    },
    {
      name: 'AI の代わりに、頼んだ人が書いた案にする',
      history: { enumerated: 'text ほかにtokenの97件' },
      law: '頼んだ人と AI の案にする',
      corrupt: (trace) =>
        trace.map((o, i) =>
          i === 1
            ? {
                ...o,
                value: (o.value as object[]).map((row) => ({
                  ...row,
                  origin: {
                    kind: 'reader',
                    userId: 'u-1',
                    displayName: '',
                    disabled: false,
                    revision: 1,
                  },
                })),
              }
            : o,
        ),
    },
  ],
});
