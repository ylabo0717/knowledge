import { differs, oracleProperty, pass } from '@tanstack/oracles';
import {
  askReview,
  type FollowedReview,
  followReview,
  handOver,
  isUndelivered,
  retryTarget,
  reviewOutcome,
} from './ai-review';
import type { Review } from './api';

const TEXT = '鍵を用意する。\n鍵を回す。';
const PICKED = { from: 8, to: 13, text: '鍵を回す。' };

/** 保存が済んだときの下書き。null は、まだ保存していない入力があるか、ほかの人が書いている */
const DRAFTS = {
  そのまま: { version: 3, text: TEXT },
  後ろに足した: { version: 4, text: `${TEXT}\n終わり。` },
  前に足した: { version: 4, text: `はじめに。${TEXT}` },
  選んだ文を消した: { version: 4, text: '鍵を用意する。\n' },
  同じ文がほかの所にだけある: { version: 4, text: '鍵を回す。\n鍵を用意する。' },
  空にした: { version: 4, text: '' },
  確かでない: null,
} as const;
type DraftName = keyof typeof DRAFTS;
/** 保存のあとの秘密情報の警告と、押したときに見せていた警告 */
const WARNINGS = [
  { now: null, warned: null },
  { now: null, warned: 'A' },
  { now: 'A', warned: 'A' },
  { now: 'A', warned: null },
  { now: 'AとB', warned: 'A' },
];
/** 選んだ文が、選んだ所にそのまま残っている下書き */
const KEPT: DraftName[] = ['そのまま', '後ろに足した'];

const WAITS = [
  '待っている',
  '保存の間に閉じた',
  '頼む間に閉じた',
  '頼む間に閉じた・取り消しは届かない',
];

oracleProperty({
  id: 'ai-review-ask',
  owns: ['lib/ai-review.ts#askReview'],
  law: {
    statement:
      '保存が済んだ下書きだけを、その version で頼む。保存できなかったか、待つ間にやめたら頼まない。頼む応答を待つ間にやめたら、その依頼を取り消し、頼んだことにしない。選んだ文が選んだ所になければ頼まず、全文にも替えない。見せていない秘密情報の警告があれば頼まない。',
    authority: '#503 と、親の #207「エディタから直接依頼する」の 2',
    limits: '保存が済んだかは、lib/pending-saves.ts と autosave.ts の検査が確かめる。',
  },
  histories: [true, false].flatMap((saved) =>
    WAITS.flatMap((wait) =>
      [true, false].flatMap((whole) =>
        (Object.keys(DRAFTS) as DraftName[]).flatMap((draft) =>
          WARNINGS.map((warning) => ({ saved, wait, whole, draft, warning })),
        ),
      ),
    ),
  ),
  label: ({ saved, wait, whole, draft, warning: { now, warned } }) =>
    [
      saved ? '保存できた' : '保存できない',
      wait,
      whole ? '全文' : '選んだ文',
      draft,
      `警告 ${warned ?? 'なし'} → ${now ?? 'なし'}`,
    ].join('・'),
  model: ({ saved, wait, whole, draft, warning }) => {
    const closed = wait.startsWith('頼む間に閉じた');
    const sent = (version: number, scope: unknown) => ({
      頼んだもの: [{ version, scope }],
      取り消したもの: closed ? ['頼んだ'] : [],
      結果: closed ? null : '頼んだ',
    });
    const refused = (結果: string | null) => ({ 頼んだもの: [], 取り消したもの: [], 結果 });
    if (wait === '保存の間に閉じた') return refused(null);
    const now = DRAFTS[draft];
    if (!saved || now === null) return refused('unsaved');
    if (!whole && !KEPT.includes(draft)) return refused('moved');
    if (warning.now !== null && warning.now !== warning.warned) return refused('secrets');
    return sent(now.version, whole ? null : { start: 8, end: 13 });
  },
  driver: async ({ saved, wait, whole, draft, warning }, observe) => {
    const 頼んだもの: unknown[] = [];
    const 取り消したもの: string[] = [];
    let open = true;
    try {
      const 結果 = await askReview({
        target: whole ? null : PICKED,
        warned: warning.warned,
        save: async () => {
          if (wait === '保存の間に閉じた') open = false;
          return saved;
        },
        wanted: () => open,
        draft: () => {
          const now = DRAFTS[draft];
          return now && { ...now, warning: warning.now };
        },
        start: async (version, scope) => {
          頼んだもの.push({ version, scope });
          if (wait.startsWith('頼む間に閉じた')) open = false;
          return '頼んだ' as const;
        },
        cancel: async (asked) => {
          取り消したもの.push(asked);
          if (wait === '頼む間に閉じた・取り消しは届かない') throw new TypeError('Failed to fetch');
        },
      });
      observe('結果', { 頼んだもの, 取り消したもの, 結果 });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('結果', '頼んだものと結果', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '選んだ文が動いていたら、全文を頼む',
      history: { enumerated: '保存できた・待っている・選んだ文・前に足した・警告 なし → なし' },
      law: '頼んだものと結果',
      corrupt: () => [
        {
          checkpoint: '結果',
          value: {
            頼んだもの: [{ version: 4, scope: null }],
            取り消したもの: [],
            結果: '頼んだ',
          },
        },
      ],
    },
    {
      name: '保存で初めて見つかった秘密情報を、見せずに送る',
      history: { enumerated: '保存できた・待っている・全文・そのまま・警告 なし → A' },
      law: '頼んだものと結果',
      corrupt: () => [
        {
          checkpoint: '結果',
          value: {
            頼んだもの: [{ version: 3, scope: null }],
            取り消したもの: [],
            結果: '頼んだ',
          },
        },
      ],
    },
    {
      name: '応答を待つ間に閉じた依頼を、そのまま渡す',
      history: { enumerated: '保存できた・頼む間に閉じた・全文・そのまま・警告 なし → なし' },
      law: '頼んだものと結果',
      corrupt: () => [
        {
          checkpoint: '結果',
          value: {
            頼んだもの: [{ version: 3, scope: null }],
            取り消したもの: [],
            結果: '頼んだ',
          },
        },
      ],
    },
  ],
});

const BODIES = {
  同じ: TEXT,
  前に足した: `はじめに。${TEXT}`,
  途中まで短い: TEXT.slice(0, 10),
  範囲より短い: '鍵',
} as const;
type BodyName = keyof typeof BODIES;
const SCOPES = { 全文: null, 選んだ所: { start: 8, end: 13 }, ほかの所: { start: 0, end: 7 } };
type ScopeName = keyof typeof SCOPES;

oracleProperty({
  id: 'ai-review-retry',
  owns: ['lib/ai-review.ts#retryTarget', 'lib/ai-review.ts#askReview'],
  law: {
    statement:
      '失敗した依頼をやり直すと、頼んだときと同じ範囲だけを頼む。その範囲に文がなくなっていれば頼まない。選んだ文の依頼が、全文の依頼に替わることはない。',
    authority: '#207「選択が外れても全文に切り替えない」',
    limits: '見せてから頼むまでに本文が変わる場合は、ai-review-ask が調べる。',
  },
  histories: (Object.keys(SCOPES) as ScopeName[]).flatMap((scope) =>
    [true, false].flatMap((known) =>
      (Object.keys(BODIES) as BodyName[]).map((body) => ({ scope, known, body })),
    ),
  ),
  label: ({ scope, known, body }) =>
    `${scope}・選んだ文を${known ? '覚えている' : '覚えていない'}・${body}`,
  model: ({ scope, known, body }) => {
    const range = SCOPES[scope];
    if (range === null) return { 見せる文: '全文', 頼んだ範囲: [null] };
    const now = BODIES[body].slice(range.start, range.end);
    const remembered = known && scope === '選んだ所';
    const shown = remembered ? PICKED.text : now;
    const same = shown === now && now !== '';
    return { 見せる文: shown, 頼んだ範囲: same ? [range] : [] };
  },
  driver: async ({ scope, known, body }, observe) => {
    const 頼んだ範囲: unknown[] = [];
    try {
      const text = BODIES[body];
      const target = retryTarget(SCOPES[scope], known ? PICKED : null, text);
      await askReview({
        target,
        warned: null,
        save: async () => true,
        wanted: () => true,
        draft: () => ({ version: 3, text, warning: null }),
        start: async (_, range) => 頼んだ範囲.push(range),
        cancel: async () => {},
      });
      observe('結果', { 見せる文: target === null ? '全文' : target.text, 頼んだ範囲 });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) => differs('結果', 'やり直す範囲', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '選んだ文の依頼を、全文でやり直す',
      history: { enumerated: '選んだ所・選んだ文を覚えていない・同じ' },
      law: 'やり直す範囲',
      corrupt: () => [{ checkpoint: '結果', value: { 見せる文: '全文', 頼んだ範囲: [null] } }],
    },
  ],
});

const ANSWERS = [
  { ok: true },
  null,
  { ok: false, trouble: 'host_missing' },
  { ok: false, trouble: 'host_outdated' },
  { ok: false, trouble: 'origin_refused' },
  { ok: false, trouble: 'host_failed' },
] as const;

oracleProperty({
  id: 'ai-review-hand-over',
  owns: ['lib/ai-review.ts#handOver'],
  law: {
    statement:
      '連携プログラムに渡せなかった依頼は取り消し、わけを返す。取り消しが届かなくても、わけは返す。渡せたか、答えが届かなければ、取り消さない。',
    authority: '#503「未導入・未認証…を区別して対処方法を示す」',
    limits: '拡張が答えるまでの時間は ai-review-bridge.ts が持つ。',
  },
  histories: ANSWERS.flatMap((answer) => [true, false].map((reachable) => ({ answer, reachable }))),
  label: ({ answer, reachable }) =>
    `${JSON.stringify(answer)}・取り消しが${reachable ? '届く' : '届かない'}`,
  model: ({ answer }) => {
    const trouble = answer !== null && !answer.ok ? answer.trouble : null;
    return { 取り消した: trouble !== null, わけ: trouble };
  },
  driver: async ({ answer, reachable }, observe) => {
    let 取り消した = false;
    try {
      const わけ = await handOver({
        ask: async () => answer,
        cancel: async () => {
          取り消した = true;
          if (!reachable) throw new TypeError('Failed to fetch');
        },
      });
      observe('結果', { 取り消した, わけ });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('結果', '取り消しとわけ', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '渡せなかった依頼を、動いているまま残す',
      history: { enumerated: '{"ok":false,"trouble":"host_missing"}・取り消しが届く' },
      law: '取り消しとわけ',
      corrupt: () => [{ checkpoint: '結果', value: { 取り消した: false, わけ: 'host_missing' } }],
    },
  ],
});

const AT = '2027-01-01T00:05:00.000Z';
const STATES = {
  動いている: { kind: 'running' },
  指摘あり: { kind: 'done', at: AT, suggested: 2, refused: 0 },
  指摘なし: { kind: 'done', at: AT, suggested: 0, refused: 0 },
  失敗: { kind: 'failed', at: AT, failure: 'signed_out' },
  取り消し: { kind: 'canceled', at: AT },
  期限切れ: { kind: 'expired' },
} as const satisfies Record<string, Review['state']>;
type StateName = keyof typeof STATES;
/** 動いている → 期限切れ → ほか、の順にしか進まない */
const RANK: Record<StateName, number> = {
  動いている: 0,
  期限切れ: 1,
  指摘あり: 2,
  指摘なし: 2,
  失敗: 2,
  取り消し: 2,
};

/** 先に頼んだ a と、あとで頼んだ b */
const review = (id: 'a' | 'b', state: StateName): Review => ({
  id,
  agent: 'codex',
  focus: [],
  instruction: null,
  baseVersion: 1,
  scope: null,
  createdAt: id === 'a' ? '2027-01-01T00:00:00.000Z' : '2027-01-01T00:01:00.000Z',
  expiresAt: id === 'a' ? '2027-01-01T00:15:00.000Z' : '2027-01-01T00:16:00.000Z',
  state: STATES[state],
});
const READS = (['a', 'b'] as const).flatMap((id) =>
  (Object.keys(STATES) as StateName[]).map((state) => ({ id, state })),
);
type Read = (typeof READS)[number];
/** 依頼がないという応答 */
const NONE = { id: 'なし', state: '' } as const;
type Answer = Read | typeof NONE;
/** 読んだ時刻。期限の前か、ちょうどか、あとか */
const TIMES = {
  期限の前: '2027-01-01T00:10:00.000Z',
  aの期限: '2027-01-01T00:15:00.000Z',
  期限のあと: '2027-01-01T01:00:00.000Z',
};
type TimeName = keyof typeof TIMES;

const newer = (now: Read | null, read: Read) =>
  now === null || (now.id === read.id ? RANK[read.state] >= RANK[now.state] : read.id === 'b');

oracleProperty({
  id: 'ai-review-follow',
  owns: ['lib/ai-review.ts#followReview'],
  law: {
    statement:
      '応答が前後して届いても、新しい依頼の、進んだほうの状態を残す。動いていた依頼が期限のあとに消えていたら、期限切れにする。結果を知らせるのは、この画面で動いているのを見ていた依頼か、まだ期限の前の依頼だけ。',
    authority: '#207「依頼後は…書き手はそのまま編集を続けられる。完了時は…結果をまとめる」',
    limits: '2 つの依頼への応答が 3 つまで届く順をすべて調べる。時計の違いは調べない。',
  },
  histories: [...READS, NONE].flatMap((first: Answer) =>
    [...READS, NONE].flatMap((second: Answer) =>
      (Object.keys(TIMES) as TimeName[]).flatMap((time) => [
        { reads: [first, second], time },
        { reads: [{ id: 'a', state: '動いている' } as Answer, first, second], time },
      ]),
    ),
  ),
  label: ({ reads, time }) =>
    `${reads.map(({ id, state }) => `${id}${state}`).join(' → ')}・${time}`,
  model: ({ reads, time }) => {
    let now: Read | null = null;
    const watched = new Set<string>();
    const early = (id: string) => time === '期限の前' || (time === 'aの期限' && id === 'b');
    for (const read of reads) {
      if (read.id === 'なし') {
        if (now?.state === '動いている' && !early(now.id))
          now = { id: (now as Read).id, state: '期限切れ' };
        continue;
      }
      if (newer(now, read)) now = read;
      if (now?.state === '動いている') watched.add(now.id);
    }
    if (now === null) return null;
    const last = now as Read;
    const before = early(last.id);
    return { id: last.id, state: last.state, 知らせる: watched.has(last.id) || before };
  },
  driver: ({ reads, time }, observe) => {
    try {
      let now: FollowedReview | null = null;
      for (const { id, state } of reads) {
        const read = id === 'なし' ? null : review(id, state);
        now = followReview(now, read, Date.parse(TIMES[time]));
      }
      if (now === null) {
        observe('結果', null);
        return;
      }
      const last = now as FollowedReview;
      const is = JSON.stringify(last.review.state);
      const state = Object.entries(STATES).find(([, value]) => JSON.stringify(value) === is)?.[0];
      observe('結果', { id: last.review.id, state: String(state), 知らせる: last.told });
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) => differs('結果', '残した依頼', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '終わったあとに届いた古い応答で、動いているに戻す',
      history: { enumerated: 'a指摘あり → a動いている・期限の前' },
      law: '残した依頼',
      corrupt: () => [
        { checkpoint: '結果', value: { id: 'a', state: '動いている', 知らせる: true } },
      ],
    },
    {
      name: '前に済んだ依頼の結果を、いつまでも知らせる',
      history: { enumerated: 'a指摘なし → a指摘なし・期限のあと' },
      law: '残した依頼',
      corrupt: () => [
        { checkpoint: '結果', value: { id: 'a', state: '指摘なし', 知らせる: true } },
      ],
    },
  ],
});

const TROUBLES = [
  null,
  { id: 'a', trouble: 'host_missing' },
  { id: 'b', trouble: 'host_failed' },
] as const;

oracleProperty({
  id: 'ai-review-outcome',
  owns: ['lib/ai-review.ts#reviewOutcome'],
  law: {
    statement:
      '指摘なしと失敗を分ける。結果が届いていれば、渡せなかったわけより結果を出す。本人が取り消したものと、前の依頼のわけは出さない。',
    authority: '#207「指摘なしと連携失敗を区別し、失敗時は再依頼できる」',
    limits: '文の中身は note-review.test.tsx で確かめる。',
  },
  histories: [true, false].flatMap((told) =>
    (Object.keys(STATES) as StateName[]).flatMap((state) =>
      TROUBLES.map((trouble) => ({ told, state, trouble })),
    ),
  ),
  label: ({ told, state, trouble }) =>
    `${state}・${told ? '知らせる' : '前のもの'}・わけ ${trouble === null ? 'なし' : trouble.id}`,
  model: ({ told, state, trouble }) => {
    const own = trouble?.id === 'a' ? { kind: 'failed', why: trouble.trouble } : null;
    if (state === '動いている') return own ?? { kind: 'running' };
    if (!told) return null;
    return {
      指摘あり: { kind: 'done', suggested: 2, refused: 0 },
      指摘なし: { kind: 'done', suggested: 0, refused: 0 },
      失敗: { kind: 'failed', why: 'signed_out' },
      取り消し: own,
      期限切れ: own ?? { kind: 'failed', why: 'timed_out' },
    }[state];
  },
  driver: ({ told, state, trouble }, observe) => {
    try {
      observe('結果', reviewOutcome({ review: review('a', state), told }, trouble));
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) => differs('結果', '出す結果', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '失敗を、指摘なしと出す',
      history: { enumerated: '失敗・知らせる・わけ なし' },
      law: '出す結果',
      corrupt: () => [{ checkpoint: '結果', value: { kind: 'done', suggested: 0, refused: 0 } }],
    },
  ],
});

const RANGE = { scope: { start: 1, end: 5 } };
/** 頼んだ内容の、サーバーの依頼との違い */
const DIFFERENT = {
  同じ内容: {},
  ほかの版: { baseVersion: 2 },
  ほかのAI: { agent: 'claude_code' },
  ほかの観点: { focus: ['typo'] },
  ほかの指示: { instruction: '短く。' },
  ほかの始まり: { scope: { start: 0, end: 5 } },
  ほかの終わり: { scope: { start: 1, end: 6 } },
  全文: { scope: null },
} satisfies Record<string, Partial<Review>>;

oracleProperty({
  id: 'ai-review-undelivered',
  owns: ['lib/ai-review.ts#isUndelivered'],
  law: {
    statement:
      '応答が届かなかった依頼は、頼む前に知らず、応答も届いていない、同じ内容の動いている依頼だけ。前から動いていたものと、済んだものは取り消さない。',
    authority: 'CLAUDE.md「応答だけが届かずに送り直す」',
    limits:
      '同じ人がほかの画面で、同じ版のまったく同じ内容を同時に頼んだ場合は見分けない。頼み直すと前の依頼は終わるので、残るのはどちらか 1 つ。',
  },
  histories: (Object.keys(STATES) as StateName[]).flatMap((state) =>
    [null, 'a', 'b'].flatMap((before) =>
      [null, 'a', 'b'].flatMap((answered) =>
        (Object.keys(DIFFERENT) as (keyof typeof DIFFERENT)[]).map((content) => ({
          state,
          known: [before, answered],
          content,
        })),
      ),
    ),
  ),
  label: ({ state, known: [before, answered], content }) =>
    `${state}・知っていたのは ${before ?? 'なし'}・応答が届いたのは ${answered ?? 'なし'}・${content}`,
  model: ({ state, known: [before, answered], content }) =>
    state === '動いている' && before !== 'a' && answered !== 'a' && content === '同じ内容',
  driver: ({ state, known, content }, observe) => {
    try {
      const asked = { ...review('a', state), ...RANGE, ...DIFFERENT[content] };
      observe('結果', isUndelivered({ ...review('a', state), ...RANGE }, asked, known));
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) => differs('結果', '取り消すか', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '前から動いている依頼を取り消す',
      history: { enumerated: '動いている・知っていたのは a・応答が届いたのは なし・同じ内容' },
      law: '取り消すか',
      corrupt: () => [{ checkpoint: '結果', value: true }],
    },
  ],
});
