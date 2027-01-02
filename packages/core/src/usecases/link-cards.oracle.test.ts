import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { LinkCardRetry, NoteRepository, ObjectStorage } from '../ports/index.js';
import { INITIAL_SITE_SETTINGS } from './admin.js';
import { noteLinkCards, readLinkPages, reserveLinkCards } from './link-cards.js';

const URL_A = 'https://a.example.com/x?key=s3cret';
const now = new Date('2027-01-01T10:00:00+09:00');

/** 横 width・縦 height の PNG の先頭。大きさを読むのに要る所だけ */
function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(45);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes.set([73, 69, 78, 68], 37);
  return bytes;
}
/** リンクのカードを使う設定か */
const settingsOf = (linkCards: boolean) => ({
  get: async () => ({ ...INITIAL_SITE_SETTINGS, linkCards }),
  update: async () => false,
});
const ascii = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));

/** 届いた画像と、カードに出す大きさ。出さないなら null */
const images: Record<
  string,
  {
    bytes: Uint8Array | 'HTTP_503' | 'HTTP_403' | 'HOST_EXCLUDED' | null;
    size: [number, number] | null;
  }
> = {
  なし: { bytes: null, size: null },
  PNG: { bytes: png(1200, 630), size: [1200, 630] },
  上限ちょうどの広さ: { bytes: png(8000, 5000), size: [8000, 5000] },
  広すぎる: { bytes: png(8000, 5001), size: null },
  SVG: { bytes: ascii('<svg xmlns="http://www.w3.org/2000/svg"/>'), size: null },
  HTML: { bytes: ascii('<!doctype html>'), size: null },
  大きさの分からない画像: { bytes: png(1200, 630).slice(0, 20), size: null },
  空: { bytes: new Uint8Array(), size: null },
  待てば読める: { bytes: 'HTTP_503', size: null },
  断られた: { bytes: 'HTTP_403', size: null },
  除いたサイトの画像: { bytes: 'HOST_EXCLUDED', size: null },
};

/** 読んだ結果。失敗のわけか、書かれた題と画像 */
type Page =
  { failure: 'TIMEOUT' | 'HTTP_404' | 'HOST_EXCLUDED' } | { title: string | null; image: string };
const pages: Page[] = [
  ...Object.keys(images).flatMap((image) => [' 題 ', '', null].map((title) => ({ title, image }))),
  { failure: 'TIMEOUT' },
  { failure: 'HTTP_404' },
  { failure: 'HOST_EXCLUDED' },
];
const nameOf = (page: Page) =>
  'failure' in page ? page.failure : `題${JSON.stringify(page.title)}・画像${page.image}`;
/** 保存の答え。used はふつう、unused は読む間にどのノートも使わなくなった、expired は画像の回収が先に始まった */
const saves = { used: true, unused: 'conflict', expired: false } as const;

oracleProperty({
  id: 'link-page-reading',
  owns: [
    'src/usecases/link-cards.ts#readLinkPages',
    'src/usecases/link-cards.ts#readLinkPage',
    'src/usecases/link-cards.ts#usableImage',
  ],
  law: {
    statement:
      '題を読めたページだけをカードにする。画像は、中身が画像で 4,000 万画素までのものだけを付け、使えなくても題は保存する。待てば読めるかもしれない画像なら、前の画像を残して読み直す。読めないか保存できなければ回数とわけを残し、待てば済むものだけを読み直す。転送先か画像が除いたサイトにあれば、回数に数えずに 1 日あけて読み直す。ログに渡すのはオリジンだけで、保存できなかったときは誤りも渡す。使われなかった画像は回収する。',
    authority: 'readLinkPages・usableImage・FailedLinkPage のコメント、依頼「画像付きで作る」',
    limits: '読む時刻の来た URL は 1 つ。保存先の動きは接続口の共通テストで確かめる。',
  },
  histories: pages.flatMap((page) =>
    [0, 3].flatMap((attempts) =>
      (Object.keys(saves) as (keyof typeof saves)[]).map((save) => ({ page, attempts, save })),
    ),
  ),
  label: ({ page, attempts, save }) => `${nameOf(page)}・${attempts} 回失敗・${save}`,
  model: ({ page, attempts, save }) => {
    const title = 'failure' in page ? null : page.title?.trim() || null;
    const size = 'failure' in page ? null : (images[page.image]?.size ?? null);
    const failed = (reason: string) => {
      const excluded = reason === 'HOST_EXCLUDED';
      const later =
        attempts === 0 && !['NO_TITLE', 'HTTP_404'].includes(reason)
          ? '2027-01-01T01:10:00.000Z'
          : null;
      const next = excluded ? '2027-01-02T01:00:00.000Z' : later;
      const counted = excluded ? attempts : attempts + 1;
      const mark = { attempts: counted, next };
      return {
        mark,
        result: [0, [['https://a.example.com', counted, reason, next, reason === 'SAVE_FAILED']]],
      };
    };
    if (title === null) {
      const { mark, result } = failed('failure' in page ? page.failure : 'NO_TITLE');
      return { recorded: [mark], result, stored: [], reserved: [] };
    }
    const text = { title, description: '説明' };
    const waiting =
      'image' in page &&
      { 待てば読める: 'HTTP_503', 除いたサイトの画像: 'HOST_EXCLUDED' }[page.image];
    if (waiting) {
      const { mark, result } = failed(waiting);
      return {
        recorded: [{ ...text, image: 'keep' }, now.toISOString(), mark],
        result,
        stored: [],
        reserved: [],
      };
    }
    const image = size && { id: 'i-1', contentType: 'image/png', width: size[0], height: size[1] };
    const lost = size !== null && save !== 'used';
    const expired = size !== null && save === 'expired' ? failed('SAVE_FAILED') : null;
    return {
      recorded: [{ ...text, image }, now.toISOString(), null, ...(expired ? [expired.mark] : [])],
      result: expired?.result ?? [1, []],
      stored: size ? [['link-cards/i-1', 45, 'image/png']] : [],
      reserved: size ? [false, ...(lost ? [true] : [])] : [],
    };
  },
  driver: async ({ page, attempts, save }, observe) => {
    const recorded: unknown[] = [];
    const stored: unknown[] = [];
    const reserved: boolean[] = [];
    const markOf = (retry: LinkCardRetry) => ({
      attempts: retry.attempts,
      next: retry.nextAttemptAt?.toISOString() ?? null,
    });
    let due = [{ url: URL_A, attempts }];
    const result = await readLinkPages({
      siteSettings: settingsOf(true),
      linkCards: {
        listDue: async (at) => (at === now ? due : []),
        recordRead: async (_url, content, { listedAt: at, retry }) => {
          recorded.push(content, at.toISOString(), retry && markOf(retry));
          due = [];
          return saves[save];
        },
        recordFailed: async (_url, retry) => {
          recorded.push(markOf(retry));
          due = [];
        },
      },
      reader: {
        read: async () =>
          'failure' in page
            ? { kind: 'failed', reason: page.failure }
            : {
                kind: 'page',
                title: page.title,
                description: ' 説明 ',
                image: images[page.image]?.bytes ?? null,
              },
      },
      storage: {
        put: async (key: string, bytes: Uint8Array, contentType: string) => {
          stored.push([key, bytes.byteLength, contentType]);
        },
      } as unknown as ObjectStorage,
      storageCleanups: {
        reserve: async (_key, at) => {
          // すぐに回収するか（置く前の予約は、あとの時刻）
          reserved.push(at <= now);
        },
        claimDue: async () => null,
        release: async () => {},
      },
      ids: { newId: () => 'i-1' },
      clock: { now: () => now },
    })
      .then(({ read, failed }) => [
        read,
        failed.map((f) => [
          f.origin,
          f.attempts,
          f.reason,
          f.nextAttemptAt?.toISOString() ?? null,
          f.error instanceof Error,
        ]),
      ])
      .catch(String);
    observe('保存', { recorded, result, stored, reserved });
  },
  check: (_, trace, expected) => differs('保存', 'カードの保存', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '読めなかったものも読めたと数える',
      history: { enumerated: 'HTTP_404・0 回失敗・used' },
      law: 'カードの保存',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), result: [1, []] } })),
    },
  ],
});

/** 続けて読む 2 つのページ。どちらも同じサイト（スキームと大文字の違いは見ない）か、2 つ目だけ別のサイトか */
const answers = ['読める', 'TIMEOUT', 'HTTP_404'] as const;
type Answer = (typeof answers)[number];
/** 止めるよう頼まれた時 */
const stops = ['止めない', '始める前', '1 つ目を読む間'] as const;

oracleProperty({
  id: 'link-page-run',
  owns: ['src/usecases/link-cards.ts#readLinkPages', 'src/usecases/link-cards.ts#readLinkPage'],
  law: {
    statement:
      '読む時刻の来たページを、尽きるまで読む。時間切れになったサイトの残りのページは、読みに行かずに時間切れとする。止めるよう頼まれたら、読み始めたものを終えてやめる。失敗を記録することもできなければ、誤りを投げる。',
    authority: 'readLinkPages のコメント',
    limits:
      '1 回の取り出しは 1 ページ。同時に読む 5 ページのうち 1 つが終わったあとの進み方は link-cards.test.ts で確かめる。',
  },
  histories: answers.flatMap((first) =>
    answers.flatMap((second) =>
      [true, false].flatMap((same) =>
        stops.flatMap((stop) =>
          [true, false].map((recordable) => ({ first, second, same, stop, recordable })),
        ),
      ),
    ),
  ),
  label: ({ first, second, same, stop, recordable }) =>
    `${first}→${same ? '同じ' : '別の'}サイトの${second}・${stop}・${recordable ? '記録できる' : '記録できない'}`,
  model: ({ first, second, same, stop, recordable }) => {
    const urls = [
      'https://a.example.com/1',
      same ? 'http://A.example.com:80/2' : 'https://b.example.com/2',
    ];
    if (stop === '始める前') return { asked: [], outcome: { read: 0, failed: [] } };
    const skipped = same && first === 'TIMEOUT';
    const both = [first, skipped ? 'TIMEOUT' : second];
    const started = stop === '止めない' ? 2 : 1;
    // 記録できない失敗に当たった所で終わる
    const stuck = recordable ? -1 : both.slice(0, started).findIndex((a) => a !== '読める');
    const reached = stuck === -1 ? started : stuck + 1;
    return {
      asked: urls.slice(0, skipped ? 1 : reached),
      outcome:
        stuck === -1
          ? {
              read: both.slice(0, started).filter((a) => a === '読める').length,
              failed: both.slice(0, started).filter((a) => a !== '読める'),
            }
          : 'Error: DB につながらない',
    };
  },
  driver: async ({ first, second, same, stop, recordable }, observe) => {
    const stopping = { aborted: false };
    if (stop === '始める前') stopping.aborted = true;
    const answerOf = new Map<string, Answer>([
      ['https://a.example.com/1', first],
      [same ? 'http://A.example.com:80/2' : 'https://b.example.com/2', second],
    ]);
    const left = [...answerOf.keys()];
    const asked: string[] = [];
    const outcome = await readLinkPages({
      stopping,
      siteSettings: settingsOf(true),
      linkCards: {
        listDue: async () => left.slice(0, 1).map((url) => ({ url, attempts: 0 })),
        recordRead: async () => {
          left.shift();
          return true;
        },
        recordFailed: async () => {
          left.shift();
          if (!recordable) throw new Error('DB につながらない');
        },
      },
      reader: {
        read: async (url) => {
          asked.push(url);
          if (stop === '1 つ目を読む間') stopping.aborted = true;
          const answer = answerOf.get(url);
          return answer === undefined || answer === '読める'
            ? { kind: 'page', title: '題', description: null, image: null }
            : { kind: 'failed', reason: answer };
        },
      },
      storage: {} as ObjectStorage,
      storageCleanups: {
        reserve: async () => {},
        claimDue: async () => null,
        release: async () => {},
      },
      ids: { newId: () => 'i-1' },
      clock: { now: () => now },
    })
      .then(({ read, failed }) => ({ read, failed: failed.map((f) => f.reason) }))
      .catch(String);
    observe('読み取り', { asked, outcome });
  },
  check: (_, trace, expected) =>
    differs('読み取り', '続けて読む', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '応答しないサイトの次のページも読みに行く',
      history: { enumerated: 'TIMEOUT→同じサイトの読める・止めない・記録できる' },
      law: '続けて読む',
      corrupt: () => [
        {
          checkpoint: '読み取り',
          value: {
            asked: ['https://a.example.com/1', 'https://a.example.com/2'],
            outcome: { read: 1, failed: ['TIMEOUT'] },
          },
        },
      ],
    },
  ],
});

oracleProperty({
  id: 'link-page-batch',
  owns: ['src/usecases/link-cards.ts#readLinkPages'],
  law: {
    statement:
      '取り出したページを、5 つずつ並べて残らず読んでから、次を取り出す。止めるよう頼まれたら、読み始めた 5 つまでで終え、次を取り出さない。',
    authority: 'readLinkPages と READ_TOGETHER のコメント',
    limits: '1 回に取り出すのは 6 ページ。どのページもすぐに読める。',
  },
  histories: ['止めない', '1 つ目', '5 つ目', '6 つ目'] as const,
  label: (stop) => `止めるのは ${stop}`,
  model: (stop) => {
    const read = stop === '1 つ目' || stop === '5 つ目' ? 5 : 6;
    return {
      taken: stop === '止めない' ? [6, 0] : [6],
      asked: read,
      outcome: { read, failed: [] },
    };
  },
  driver: async (stop, observe) => {
    const stopping = { aborted: false };
    const urls = [1, 2, 3, 4, 5, 6].map((n) => `https://a.example.com/${n}`);
    const left = new Set(urls);
    const stopAt = { 止めない: null, '1 つ目': 1, '5 つ目': 5, '6 つ目': 6 }[stop];
    const taken: number[] = [];
    let asked = 0;
    const outcome = await readLinkPages({
      stopping,
      siteSettings: settingsOf(true),
      linkCards: {
        listDue: async () => {
          taken.push(left.size);
          return [...left].map((url) => ({ url, attempts: 0 }));
        },
        recordRead: async (url) => {
          left.delete(url);
          return true;
        },
        recordFailed: async () => {},
      },
      reader: {
        read: async () => {
          asked++;
          if (asked === stopAt) stopping.aborted = true;
          return { kind: 'page', title: '題', description: null, image: null };
        },
      },
      storage: {} as ObjectStorage,
      storageCleanups: {
        reserve: async () => {},
        claimDue: async () => null,
        release: async () => {},
      },
      ids: { newId: () => 'i-1' },
      clock: { now: () => now },
    }).catch(String);
    observe('読み取り', { taken, asked, outcome });
  },
  check: (_, trace, expected) =>
    differs('読み取り', '並べて読む', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '止めるよう頼まれても、残りを読む',
      history: { enumerated: '止めるのは 1 つ目' },
      law: '並べて読む',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: { ...(o.value as object), asked: 6 } })),
    },
  ],
});

const slot = (url: string) => `<p class="link-card-slot"><a href="${url}">x</a></p>`;
const urlsFrom = (site: string, count: number) =>
  Array.from({ length: count }, (_, i) => `https://${site}.example.com/${i}`);
/** 公開中の版にある URL。null はノートがない */
const bodyUrls: Record<string, string[] | null> = {
  消えた: null,
  なし: [],
  '1 つ': [URL_A],
  上限を超える: urlsFrom('body', 31),
};
/** コメントごとの URL */
const commentUrls: Record<string, string[][]> = {
  なし: [],
  本文と同じ: [[URL_A]],
  '2 件': [[URL_A, 'https://b.example.com/'], ['https://c.example.com/']],
  上限を超える: [urlsFrom('c1', 60), urlsFrom('c2', 41)],
  重なりを除くと上限ちょうど: [[URL_A, URL_A], urlsFrom('c', 99)],
  同じURLのコメントが多い: [
    ...Array.from({ length: 100 }, () => [URL_A]),
    ['https://c.example.com/'],
  ],
};

oracleProperty({
  id: 'link-card-reservation',
  owns: ['src/usecases/link-cards.ts#reserveLinkCards'],
  law: {
    statement:
      '公開かコメントの書き込み・編集・削除を受けたら、そのノートのカードを、いまの公開中の版とコメントにある URL だけにする。本文は先頭の 30 件、コメントはリンクのある先頭の 100 件から、全体で 100 件まで。ノートがなければ、コメントが残っていてもカードをなくす。30 日より前に読んだものは、公開を受けたときだけ読み直す。',
    authority: 'reserveLinkCards・COMMENT_LINK_CARD_MAX・FRESH_MS のコメント',
    limits: 'URL の選び方は link-card.oracle.test.ts で確かめる。',
  },
  histories: Object.keys(bodyUrls).flatMap((body) =>
    Object.keys(commentUrls).flatMap((comments) =>
      (['note', 'comment'] as const).map((cause) => ({ body, comments, cause })),
    ),
  ),
  label: ({ body, comments, cause }) => `本文${body}・コメント${comments}・${cause}`,
  model: ({ body, comments, cause }) => {
    const inBody = bodyUrls[body];
    const inComments = (commentUrls[comments] ?? []).slice(0, 100).flat();
    const urls = inBody ? [...inBody.slice(0, 30), ...[...new Set(inComments)].slice(0, 100)] : [];
    return [
      [
        'n-1',
        [...new Set(urls)],
        now.toISOString(),
        cause === 'note' ? '2026-12-02T01:00:00.000Z' : null,
      ],
    ];
  },
  driver: async ({ body, comments, cause }, observe) => {
    const calls: unknown[] = [];
    const inBody = bodyUrls[body];
    await reserveLinkCards(
      {
        notes: {
          findById: async () =>
            (inBody ? { renderedHtml: inBody.map(slot).join('') } : null) as Awaited<
              ReturnType<NoteRepository['findById']>
            >,
        },
        comments: {
          listHtmlWithLinkCards: async (_id, limit) =>
            (commentUrls[comments] ?? []).map((urls) => urls.map(slot).join('')).slice(0, limit),
        },
        linkCards: {
          replaceNote: async (id, urls, at) => {
            calls.push([id, urls, at.now.toISOString(), at.staleBefore?.toISOString() ?? null]);
          },
        },
        webOrigin: 'https://knowledge.example.com',
        clock: { now: () => now },
      },
      'n-1',
      cause,
    ).catch((error: unknown) => calls.push(String(error)));
    observe('予約', calls);
  },
  check: (_, trace, expected) => differs('予約', 'カードの予約', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'なくなった URL を残す',
      history: { enumerated: '本文なし・コメントなし・note' },
      law: 'カードの予約',
      corrupt: () => [{ checkpoint: '予約', value: [['n-1', [URL_A], now.toISOString()]] }],
    },
  ],
});

/** ノートのカードを取りに来る人と、そのノートの公開範囲 */
const noteStates = ['public', 'restricted', 'private', 'ゴミ箱', 'ない'] as const;
const readers = ['持ち主', '指定した人', 'ほかの人', '管理者'] as const;

oracleProperty({
  id: 'note-link-cards',
  owns: ['src/usecases/link-cards.ts#noteLinkCards'],
  law: {
    statement:
      'カードは、そのノートを読める人にだけ、そのノートの分を返す。読めないノートは、管理者でも、ないノートと同じ答えにする。管理者が止めている間は、読めるノートでも空にする。',
    authority: 'noteLinkCards のコメント、依頼「管理者が止められる」',
    limits: 'カードが空か 1 件。どの URL がノートの分かは、接続口の共通テストで確かめる。',
  },
  histories: noteStates.flatMap((state) =>
    readers.flatMap((reader) => [true, false].map((shown) => ({ state, reader, shown }))),
  ),
  label: ({ state, reader, shown }) => `${state}・${reader}・${shown ? 'カード' : 'URL'}`,
  model: ({ state, reader, shown }) => {
    const readable =
      state === 'public' ||
      (state === 'restricted' && (reader === '持ち主' || reader === '指定した人')) ||
      (state === 'private' && reader === '持ち主');
    if (!readable) return null;
    return shown ? ['n-1'] : [];
  },
  driver: async ({ state, reader, shown }, observe) => {
    const note =
      state === 'ない'
        ? null
        : {
            owner: { id: '持ち主' },
            visibility: state === 'ゴミ箱' ? 'public' : state,
            readerIds: ['指定した人'],
            coEditorIds: [],
            deletedAt: state === 'ゴミ箱' ? now : null,
          };
    const cards = await noteLinkCards(
      {
        notes: { findById: async () => note } as unknown as NoteRepository,
        linkCards: {
          // 渡されたノートの ID を題にして、どのノートの分を聞いたかを見る
          listForNote: async (id) => [{ url: URL_A, title: id, description: null, image: null }],
        },
        siteSettings: settingsOf(shown),
      },
      { kind: 'session', userId: reader, role: reader === '管理者' ? 'admin' : 'member' },
      'n-1',
    ).catch((error) => [{ title: String(error) }]);
    observe('答え', cards ? cards.map(({ title }) => title) : cards);
  },
  check: (_, trace, expected) =>
    differs('答え', 'ノートのカード', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '読めないノートのカードも返す',
      history: { enumerated: 'private・ほかの人・カード' },
      law: 'ノートのカード',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: ['n-1'] })),
    },
  ],
});

oracleProperty({
  id: 'link-cards-stopped',
  owns: ['src/usecases/link-cards.ts#readLinkPages'],
  law: {
    statement:
      '管理者が止めている間は、外のサイトにつながない。読む予約は残し、使う設定に戻したら読む。途中で止めたら、読み始めたものを終えてやめる。',
    authority: '依頼「管理者が止められる」、readLinkPages のコメント',
    limits: '7 ページ。続けて読むのは、1 ページずつか全部まとめて。',
  },
  // stopAt は管理者が止めるとき。0 は読み始める前、1 は最初のページを読んでいる間、null は止めない
  histories: [0, 1, null].flatMap((stopAt) => [1, 7].map((batch) => ({ stopAt, batch }))),
  label: ({ stopAt, batch }) =>
    `${batch} ページずつ・${stopAt === null ? '止めない' : stopAt === 0 ? '初めから止める' : '途中で止める'}`,
  // 途中で止めたときは、もう読み始めていた分（並べて読む 5 ページまで）だけを読む
  model: ({ stopAt, batch }) => [stopAt === null ? 7 : stopAt === 0 ? 0 : Math.min(batch, 5), 7],
  driver: async ({ stopAt, batch }, observe) => {
    const due = new Set(Array.from({ length: 7 }, (_, i) => `https://${i}.example.com/`));
    let asked = 0;
    let on = stopAt !== 0;
    const run = () =>
      readLinkPages({
        siteSettings: {
          ...settingsOf(true),
          get: async () => ({ ...INITIAL_SITE_SETTINGS, linkCards: on }),
        },
        linkCards: {
          listDue: async () => [...due].slice(0, batch).map((url) => ({ url, attempts: 0 })),
          recordRead: async (url) => due.delete(url),
          recordFailed: async () => {},
        },
        reader: {
          read: async () => {
            asked++;
            if (asked === stopAt) on = false;
            return { kind: 'page', title: '題', description: null, image: null };
          },
        },
        storage: {} as ObjectStorage,
        storageCleanups: {
          reserve: async () => {},
          claimDue: async () => null,
          release: async () => {},
        },
        ids: { newId: () => 'i-1' },
        clock: { now: () => now },
      });
    await run();
    const stopped = asked;
    on = true;
    await run();
    observe('つないだ回数', [stopped, asked]);
  },
  check: (_, trace, expected) =>
    differs('つないだ回数', '止めている間の読み取り', String(trace[0]?.value), String(expected)) ??
    pass,
  calibrations: [
    {
      name: '止めていてもつなぐ',
      history: { enumerated: '7 ページずつ・途中で止める' },
      law: '止めている間の読み取り',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: [7, 7] })),
    },
  ],
});

/** 管理者とジョブ処理の、起こりうる手。時刻は手ごとに 1 時間進む */
const steps = ['除く', 'やめる', '読む'] as const;
type Step = (typeof steps)[number];
const sequences = (length: number): Step[][] =>
  length === 0
    ? [[]]
    : sequences(length - 1).flatMap((done) => steps.map((step) => [...done, step]));
/** 除くサイトのページの、初めの状態 */
const startStates = ['未読', '1 回失敗', '読んだ'] as const;
const TARGET = 'https://www.target.example/page';
const OTHER = 'https://other.example/';

oracleProperty({
  id: 'link-cards-excluded',
  owns: ['src/usecases/link-cards.ts#readLinkPages', 'src/usecases/link-cards.ts#noteLinkCards'],
  law: {
    statement:
      '管理者が除いたサイトは、除いている間、カードに出さず、つながない。失敗とも数えない。ほかのサイトは変わらず読む。除くのをやめれば、読んであったカードはすぐに戻り、読んでいなかったページは、公開し直さなくても 1 時間後までに読む。',
    authority: '依頼「カードにしないサイトを選べる」、readLinkPages・noteLinkCards のコメント',
    limits:
      'ページは、除くサイトとほかのサイトの 1 つずつ。4 手まで。除いたかの見分け方は link-card.oracle.test.ts で確かめる。',
  },
  histories: startStates.flatMap((start) => sequences(4).map((sequence) => ({ start, sequence }))),
  label: ({ start, sequence }) => `${start}: ${sequence.join('→')}`,
  model: ({ start, sequence }) => {
    const shown = new Set(start === '読んだ' ? [TARGET] : []);
    let excluded = false;
    return sequence.map((step) => {
      if (step !== '読む') excluded = step === '除く';
      const asked =
        step === '読む'
          ? [TARGET, OTHER].filter((url) => !shown.has(url) && !(excluded && url === TARGET))
          : [];
      for (const url of asked) shown.add(url);
      return {
        asked,
        failed: [],
        shown: [...shown].filter((url) => !(excluded && url === TARGET)).sort(),
        attempts: start === '1 回失敗' && !shown.has(TARGET) ? 1 : 0,
      };
    });
  },
  driver: async ({ start, sequence }, observe) => {
    const hour = 60 * 60_000;
    let at = now;
    let hosts: string[] = [];
    const cards = new Map<string, LinkCardRetry & { read: boolean }>([
      [
        TARGET,
        {
          attempts: start === '1 回失敗' ? 1 : 0,
          nextAttemptAt: start === '読んだ' ? null : now,
          read: start === '読んだ',
        },
      ],
      [OTHER, { attempts: 0, nextAttemptAt: now, read: false }],
    ]);
    const settings = {
      get: async () => ({ ...INITIAL_SITE_SETTINGS, linkCardExcludedHosts: hosts }),
      update: async () => false,
    };
    const views: unknown[] = [];
    try {
      for (const step of sequence) {
        at = new Date(at.getTime() + hour);
        const asked: string[] = [];
        let failed: unknown[] = [];
        if (step !== '読む') hosts = step === '除く' ? ['target.example'] : [];
        else {
          ({ failed } = await readLinkPages({
            siteSettings: settings,
            linkCards: {
              listDue: async (due) =>
                [...cards].flatMap(([url, { attempts, nextAttemptAt }]) =>
                  nextAttemptAt !== null && nextAttemptAt <= due ? [{ url, attempts }] : [],
                ),
              recordRead: async (url) => {
                cards.set(url, { attempts: 0, nextAttemptAt: null, read: true });
                return true;
              },
              recordFailed: async (url, retry) => {
                cards.set(url, { ...retry, read: cards.get(url)?.read === true });
              },
            },
            reader: {
              read: async (url) => {
                asked.push(url);
                return { kind: 'page', title: '題', description: null, image: null };
              },
            },
            storage: {} as ObjectStorage,
            storageCleanups: {
              reserve: async () => {},
              claimDue: async () => null,
              release: async () => {},
            },
            ids: { newId: () => 'i-1' },
            clock: { now: () => at },
          }));
        }
        const shown = await noteLinkCards(
          {
            notes: {
              findById: async () => ({
                owner: { id: 'u-1' },
                visibility: 'public',
                readerIds: [],
                coEditorIds: [],
                deletedAt: null,
              }),
            } as unknown as NoteRepository,
            linkCards: {
              listForNote: async () =>
                [...cards].flatMap(([url, { read }]) =>
                  read ? [{ url, title: '題', description: null, image: null }] : [],
                ),
            },
            siteSettings: settings,
          },
          { kind: 'session', userId: 'u-1', role: 'member' },
          'n-1',
        );
        views.push({
          asked,
          failed,
          shown: shown?.map(({ url }) => url).sort(),
          attempts: cards.get(TARGET)?.attempts,
        });
      }
      observe('手ごと', views);
    } catch (error) {
      observe('手ごと', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('手ごと', '除いたサイトの扱い', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '除いたサイトにつなぐ',
      history: { enumerated: '未読: 除く→読む→読む→読む' },
      law: '除いたサイトの扱い',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: (o.value as object[]).map((view) => ({ ...view, asked: [TARGET] })),
        })),
    },
  ],
});
