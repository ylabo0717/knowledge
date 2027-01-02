import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { Attachment, StoredImage } from '../domain/attachment.js';
import { smallImageWidth } from '../domain/small-image.js';
import type {
  AttachmentRepository,
  CommentRepository,
  NoteRepository,
  ObjectStorage,
} from '../ports/index.js';
import { readAttachment, shrinkPendingImages } from './attachments.js';
import { memorySettingGroup } from './memory-setting-group.js';

/** 1 回の試しの結果。light は軽くなった、same は同じ重さ、broken は描けない、cut は途中で切れた、down は仕組みの失敗、gone は本体がない */
const OUTCOMES = ['light', 'same', 'broken', 'cut', 'down', 'gone'] as const;
type Outcome = (typeof OUTCOMES)[number];

const PICTURES = {
  jpeg: { contentType: 'image/jpeg', moving: false },
  png: { contentType: 'image/png', moving: false },
  'png 動く': { contentType: 'image/png', moving: true },
  'png 途中で終わる': { contentType: 'image/png', moving: false },
  webp: { contentType: 'image/webp', moving: false },
  'webp 透ける': { contentType: 'image/webp', moving: false },
  'webp 動く': { contentType: 'image/webp', moving: true },
  'webp 動いて透ける': { contentType: 'image/webp', moving: true },
  gif: { contentType: 'image/gif', moving: true },
  図: { contentType: 'image/svg+xml', moving: false },
  PDF: { contentType: 'application/pdf', moving: false },
} as const;
type Picture = keyof typeof PICTURES;

const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
/** 中身が 0 を length 個並べた PNG のチャンク */
const chunk = (type: string, length: number) => [
  0,
  0,
  0,
  length,
  ...ascii(type),
  ...Array(length + 4).fill(0),
];
const pngHead = [0x89, ...ascii('PNG\r\n\x1a\n'), ...chunk('IHDR', 13)];
const webp = (chunkName: string, flags: number) => [
  ...ascii('RIFF'),
  ...[40, 0, 0, 0],
  ...ascii(`WEBP${chunkName}`),
  ...[10, 0, 0, 0],
  flags,
  ...Array(20).fill(0),
];
const BYTES: Record<Picture, number[]> = {
  jpeg: [0xff, 0xd8, 0xff, ...Array(40).fill(0)],
  png: [...pngHead, ...chunk('gAMA', 4), ...chunk('IDAT', 9), ...chunk('acTL', 8)],
  'png 動く': [...pngHead, ...chunk('gAMA', 4), ...chunk('acTL', 8), ...chunk('IDAT', 9)],
  'png 途中で終わる': pngHead,
  // 先頭のチャンクが VP8X でなければ、同じ位置は印ではなく画像のデータ
  webp: webp('VP8 ', 0xff),
  'webp 透ける': webp('VP8X', 0x10),
  'webp 動く': webp('VP8X', 0x02),
  'webp 動いて透ける': webp('VP8X', 0x12),
  gif: [...ascii('GIF89a'), ...Array(40).fill(0)],
  図: ascii('<svg content="&lt;mxfile">'),
  PDF: ascii('%PDF-1.7'),
};

interface History {
  picture: Picture;
  width: number | null;
  outcomes: readonly Outcome[];
}

const repeat = (length: number): Outcome[][] =>
  length === 0
    ? [[]]
    : repeat(length - 1).flatMap((rest) => OUTCOMES.map((outcome) => [...rest, outcome]));

const histories: History[] = [
  ...(Object.keys(PICTURES) as Picture[]).flatMap((picture) =>
    [null, 1, 1599, 1600, 1601, 4000].flatMap((width) =>
      OUTCOMES.map((outcome) => ({ picture, width, outcomes: [outcome] })),
    ),
  ),
  ...repeat(4).map((outcomes) => ({ picture: 'jpeg' as const, width: 4000, outcomes })),
];

const SMALL = Uint8Array.of(7);
const now = new Date('2027-01-01T10:00:00+09:00');

/** 1 つのファイルだけを持つ依存で、outcomes の数だけジョブを回す */
async function play({ picture, width, outcomes }: History) {
  const original = Uint8Array.from(BYTES[picture]);
  const attachment: Attachment = {
    id: 'a',
    uploaderId: 'owner',
    storageKey: 'attachments/a',
    filename: 'a',
    contentType: PICTURES[picture].contentType,
    size: original.length,
    sha256: '',
    imageSize: width === null ? null : { width, height: 3 },
    createdAt: now,
  };
  let saved: StoredImage | null | undefined;
  let failures = 0;
  const reserved = new Set<string>();
  const objects = new Map<string, Uint8Array>();
  const attachments = {
    findById: async () => attachment,
    listPendingSmallImages: async () =>
      saved === undefined && smallImageWidth(attachment) !== null ? [attachment] : [],
    postponePreview: async () => {},
    countPreviewFailure: async () => ++failures,
    saveSmallImage: async (_: string, image: StoredImage | null) => {
      saved = image;
      if (image) reserved.delete(image.storageKey);
      return true;
    },
    findSmallImage: async () => saved ?? null,
  } as Partial<AttachmentRepository> as AttachmentRepository;
  const storage = {
    put: async (key: string, body: Uint8Array, contentType: string) => {
      if (!reserved.has(key)) throw new Error('予約せずに置いた');
      objects.set(key, body);
      return { key, size: body.length, contentType };
    },
    get: async (key: string) => {
      const body = objects.get(key);
      return body ? { body, contentType: '' } : null;
    },
    head: async (key: string) => {
      const body = objects.get(key);
      return body ? { key, size: body.length, contentType: '' } : null;
    },
  } as Partial<ObjectStorage> as ObjectStorage;
  let seq = 0;
  const deps = {
    attachments,
    storage,
    storageCleanups: {
      reserve: async (key: string) => {
        reserved.add(key);
      },
      claimDue: async () => null,
      release: async () => {},
    },
    notes: {
      isAttachmentListedFor: async (_: unknown, reader: string) => reader === 'reader',
    } as Partial<NoteRepository> as NoteRepository,
    comments: {
      noteIdsUsingAttachment: async () => [],
    } as Partial<CommentRepository> as CommentRepository,
    settingGroups: memorySettingGroup<'siteGuide'>('siteGuide', null).settingGroups,
    peerReviews: { listSharing: async () => [], usedAttachmentIds: async () => [] },
    ids: { newId: () => `${++seq}` },
    clock: { now: () => now },
  };
  let asked = 0;
  for (const outcome of outcomes) {
    if (outcome === 'gone') objects.delete(attachment.storageKey);
    else objects.set(attachment.storageKey, original);
    const images = {
      shrink: async (_: Uint8Array, __: string, to: number) => {
        asked++;
        if (outcome === 'down') throw new Error('つながらない');
        if (outcome === 'cut') return 'interrupted' as const;
        if (outcome === 'broken') return null;
        const bytes = outcome === 'light' ? SMALL : original;
        return { bytes, width: to, height: 1 };
      },
    };
    await shrinkPendingImages({ ...deps, images }).catch(() => {});
  }
  objects.set(attachment.storageKey, original);
  const readBy = async (userId: string) => {
    const read = (variant?: 'small') =>
      readAttachment(deps, { kind: 'session', userId, role: 'member' }, 'a', variant);
    const small = await read('small');
    return `${small && `${small.contentType} ${small.body.size}`} / ${(await read())?.body.size}`;
  };
  return {
    asked,
    owner: await readBy('owner'),
    reader: await readBy('reader'),
    stranger: await readBy('stranger'),
    width: saved?.width ?? null,
    left: reserved.size,
  };
}

/** 約束から出す答え */
function expected({ picture, width, outcomes }: History) {
  const { contentType, moving } = PICTURES[picture];
  const wide =
    ['image/jpeg', 'image/png', 'image/webp'].includes(contentType) &&
    width !== null &&
    width > 1600;
  let state: 'waiting' | 'small' | 'original' = wide ? 'waiting' : 'original';
  let asked = 0;
  let suspicious = 0;
  for (const outcome of outcomes) {
    if (state !== 'waiting') break;
    if (outcome === 'gone') {
      if (++suspicious === 3) state = 'original';
      continue;
    }
    if (moving) {
      state = 'original';
      continue;
    }
    asked++;
    if (outcome === 'light') state = 'small';
    else if (outcome === 'same' || outcome === 'broken') state = 'original';
    else if (outcome === 'cut' && ++suspicious === 3) state = 'original';
  }
  const size = BYTES[picture].length;
  const readable = `${state === 'small' ? 'image/webp 1' : null} / ${size}`;
  return {
    asked,
    owner: readable,
    reader: readable,
    stranger: 'null / undefined',
    width: state === 'small' ? 1600 : null,
    left: 0,
  };
}

const answer = (corrupted: Partial<ReturnType<typeof expected>>) => (value: unknown) => ({
  ...(value as ReturnType<typeof expected>),
  ...corrupted,
});

oracleProperty({
  id: 'small-images',
  owns: [
    'src/usecases/attachments.ts#shrinkPendingImages',
    'src/usecases/attachments.ts#shrinkImage',
    'src/usecases/attachments.ts#putReserved',
    'src/domain/small-image.ts#smallImageWidth',
    'src/domain/small-image.ts#isAnimated',
    'src/domain/small-image.ts#isShrinkableContentType',
  ],
  law: {
    statement:
      '幅が 1600 を超える動かない写真だけを小さくし、軽くなったときだけ、本体と同じ人に読ませる。動く画像・軽くならない写真・描けない写真は本体のまま送ると決めて試し直さない。途中で切れるか本体がないことが 3 回あれば、やめる。仕組みの失敗は何度でも試し直す。',
    authority: 'issue #557（動く画像は動いたまま。ノートを読めない人は、小さくした写真も読めない）',
    limits:
      '種類 11 × 幅 6 × 1 回の結果 6 と、広い JPEG での 4 回までの結果の並びすべて。ファイルは 1 つ。実際に描くこと、DB とストレージは、それぞれのテストで確かめる。',
  },
  histories,
  label: ({ picture, width, outcomes }) => `${picture} ${width} ${outcomes.join(' ')}`,
  model: expected,
  driver: async (history, observe) => {
    try {
      observe('結果', await play(history));
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, model) =>
    differs('小さくした写真', '約束のとおり', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: '動く画像も小さくする',
      history: { enumerated: 'png 動く 4000 light' },
      law: '約束のとおり',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: answer({ asked: 1, width: 1600 })(o.value) })),
    },
    {
      name: '読めない人にも小さくした写真を読ませる',
      history: { enumerated: 'jpeg 4000 light' },
      law: '約束のとおり',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: answer({ stranger: 'image/webp 1 / undefined' })(o.value),
        })),
    },
  ],
});
