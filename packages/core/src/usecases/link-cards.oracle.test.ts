import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteRepository, ObjectStorage } from '../ports/index.js';
import { readLinkPages, reserveLinkCards } from './link-cards.js';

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
const ascii = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));

/** 届いた画像と、カードに出す大きさ。出さないなら null */
const images: Record<string, { bytes: Uint8Array | null; size: [number, number] | null }> = {
  なし: { bytes: null, size: null },
  PNG: { bytes: png(1200, 630), size: [1200, 630] },
  上限ちょうどの広さ: { bytes: png(8000, 5000), size: [8000, 5000] },
  広すぎる: { bytes: png(8000, 5001), size: null },
  SVG: { bytes: ascii('<svg xmlns="http://www.w3.org/2000/svg"/>'), size: null },
  HTML: { bytes: ascii('<!doctype html>'), size: null },
  空: { bytes: new Uint8Array(), size: null },
};

/** 読んだ結果。失敗のわけか、書かれた題と画像 */
type Page = { failure: 'TIMEOUT' | 'HTTP_404' } | { title: string | null; image: string };
const pages: Page[] = [
  ...Object.keys(images).flatMap((image) => [' 題 ', '', null].map((title) => ({ title, image }))),
  { failure: 'TIMEOUT' },
  { failure: 'HTTP_404' },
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
      '題を読めたページだけをカードにする。画像は、中身が画像で 4,000 万画素までのものだけを付け、使えなくても題は保存する。読めなければ回数とわけを残し、待てば読めるものだけを読み直す。ログに渡すのはオリジンだけ。使われなかった画像は回収する。',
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
    if (title === null) {
      const reason = 'failure' in page ? page.failure : 'NO_TITLE';
      const next = reason === 'TIMEOUT' && attempts === 0 ? '2027-01-01T01:10:00.000Z' : null;
      return {
        recorded: [{ attempts: attempts + 1, next }],
        result: [0, [['https://a.example.com', attempts + 1, reason, next]]],
        stored: [],
        reserved: [],
      };
    }
    const image = size && { id: 'i-1', contentType: 'image/png', width: size[0], height: size[1] };
    const lost = size !== null && save !== 'used';
    return {
      recorded: [{ title, description: '説明', image }],
      // 置いた画像を登録できないのは、読む間に止まるなどの異常なので、投げて次の回に読み直す
      result: size !== null && save === 'expired' ? 'error' : [1, []],
      stored: size ? [['link-cards/i-1', 45, 'image/png']] : [],
      reserved: size ? [false, ...(lost ? [true] : [])] : [],
    };
  },
  driver: async ({ page, attempts, save }, observe) => {
    const recorded: unknown[] = [];
    const stored: unknown[] = [];
    const reserved: boolean[] = [];
    let due = [{ url: URL_A, attempts }];
    const result = await readLinkPages({
      linkCards: {
        listDue: async (at) => (at === now ? due : []),
        recordRead: async (_url, content) => {
          recorded.push(content);
          due = [];
          return saves[save];
        },
        recordFailed: async (_url, failure) => {
          recorded.push({
            attempts: failure.attempts,
            next: failure.nextAttemptAt?.toISOString() ?? null,
          });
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
        failed.map((f) => [f.origin, f.attempts, f.reason, f.nextAttemptAt?.toISOString() ?? null]),
      ])
      // 登録できなかったことのほかの例外は、そのまま見せる
      .catch((error) => (String(error).includes('登録が') ? 'error' : String(error)));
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

const slot = `<p class="link-card-slot"><a href="${URL_A}">x</a></p>`;
const notes: Record<string, { renderedHtml: string } | null> = {
  カードあり: { renderedHtml: slot },
  カードなし: { renderedHtml: '<p>本文</p>' },
  消えた: null,
};

oracleProperty({
  id: 'link-card-reservation',
  owns: ['src/usecases/link-cards.ts#reserveLinkCards'],
  law: {
    statement:
      '公開を受けたら、そのノートのカードを、いまの公開中の版にある URL だけにする。ノートがなければ、カードもなくす。30 日より前に読んだものは読み直す。',
    authority: 'reserveLinkCards と FRESH_MS のコメント',
    limits: 'URL の選び方は link-card.oracle.test.ts で確かめる。',
  },
  histories: Object.keys(notes),
  label: (name) => name,
  model: (name) =>
    notes[name] === null
      ? [['n-1', 'なくす', now.toISOString()]]
      : [
          [
            'n-1',
            name === 'カードあり' ? [URL_A] : [],
            now.toISOString(),
            '2026-12-02T01:00:00.000Z',
          ],
        ],
  driver: async (name, observe) => {
    const calls: unknown[] = [];
    await reserveLinkCards(
      {
        notes: {
          findById: async () => notes[name] as Awaited<ReturnType<NoteRepository['findById']>>,
        },
        linkCards: {
          replaceNote: async (id, urls, at) => {
            calls.push([id, urls, at.now.toISOString(), at.staleBefore.toISOString()]);
          },
          removeNote: async (id, at) => {
            calls.push([id, 'なくす', at.toISOString()]);
          },
        },
        webOrigin: 'https://knowledge.example.com',
        clock: { now: () => now },
      },
      'n-1',
    ).catch((error: unknown) => calls.push(String(error)));
    observe('予約', calls);
  },
  check: (_, trace, expected) => differs('予約', 'カードの予約', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'なくなった URL を残す',
      history: { enumerated: 'カードなし' },
      law: 'カードの予約',
      corrupt: () => [{ checkpoint: '予約', value: [['n-1', [URL_A], now.toISOString()]] }],
    },
  ],
});
