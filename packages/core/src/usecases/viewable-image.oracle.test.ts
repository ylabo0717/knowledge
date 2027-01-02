import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { Attachment, StoredImage } from '../domain/attachment.js';
import type {
  AttachmentRepository,
  CommentRepository,
  NoteRepository,
  ObjectStorage,
} from '../ports/index.js';
import { readViewableImage } from './attachments.js';
import { memorySettingGroup } from './memory-setting-group.js';

const TYPES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/svg+xml',
  'application/pdf',
  'text/plain',
  'video/mp4',
] as const;
const READERS = ['owner', 'reader', 'stranger'] as const;
/** 上限の 70 万バイト と 3000 ピクセルの境目 */
const SIZES = [1, 700_000, 700_001, 20 * 1024 * 1024] as const;
const SIDES = [null, [1, 1], [3000, 3000], [3001, 1], [1, 3001]] as const satisfies readonly (
  | null
  | readonly [number, number]
)[];
type Side = (typeof SIDES)[number];

interface History {
  type: (typeof TYPES)[number];
  reader: (typeof READERS)[number];
  size: number;
  side: Side;
  /** 小さくした写真。なければ null */
  small: { size: number; side: Exclude<Side, null> } | null;
  /** ストレージからなくなっている。情報を見たあと読むまでに消えるのが late */
  gone?: 'early' | 'late';
}

const smalls: History['small'][] = [
  null,
  ...SIZES.slice(0, 3).flatMap((size) =>
    SIDES.flatMap((side) => (side === null ? [] : [{ size, side }])),
  ),
];
const histories: History[] = [
  ...TYPES.flatMap((type) =>
    READERS.flatMap((reader) =>
      SIZES.flatMap((size) =>
        SIDES.flatMap((side) => smalls.map((small) => ({ type, reader, size, side, small }))),
      ),
    ),
  ),
  ...(['early', 'late'] as const).flatMap((gone) =>
    READERS.flatMap((reader) =>
      [null, { size: 1, side: [1, 1] as const }].map((small) => ({
        type: 'image/png' as const,
        reader,
        size: 1,
        side: [1, 1] as const,
        small,
        gone,
      })),
    ),
  ),
];

/** 大きさだけを持つ中身。20 MiB を何千回も作らないよう、大きさごとに 1 つを使い回す */
const bodies = new Map<number, Uint8Array>();
const bodyOf = (size: number) => {
  const body = bodies.get(size) ?? new Uint8Array(size);
  bodies.set(size, body);
  return body;
};

async function play({ type, reader, size, side, small, gone }: History) {
  const attachment: Attachment = {
    id: 'a',
    uploaderId: 'owner',
    storageKey: 'attachments/a',
    filename: 'a',
    contentType: type,
    size,
    sha256: '',
    imageSize: side && { width: side[0], height: side[1] },
    createdAt: new Date('2027-01-02T10:00:00+09:00'),
  };
  const stored: StoredImage | null = small && {
    storageKey: 'small',
    contentType: 'image/webp',
    width: small.side[0],
    height: small.side[1],
  };
  const sizeOf = (key: string) => (key === 'small' && small ? small.size : size);
  /** 本体を読んだ大きさ。返さない大きな画像を、メモリーに読み込まないか */
  let loaded = 0;
  const image = await readViewableImage(
    {
      attachments: {
        findById: async () => attachment,
        findSmallImage: async () => stored,
      } as Partial<AttachmentRepository> as AttachmentRepository,
      storage: {
        head: async (key: string) =>
          gone === 'early' ? null : { key, size: sizeOf(key), contentType: '' },
        get: async (key: string) => {
          if (gone) return null;
          loaded += sizeOf(key);
          return { body: bodyOf(sizeOf(key)), contentType: '' };
        },
      } as Partial<ObjectStorage> as ObjectStorage,
      notes: {
        isAttachmentListedFor: async (_: unknown, userId: string) => userId === 'reader',
      } as Partial<NoteRepository> as NoteRepository,
      comments: {
        noteIdsUsingAttachment: async () => [],
      } as Partial<CommentRepository> as CommentRepository,
      settingGroups: memorySettingGroup<'siteGuide'>('siteGuide', null).settingGroups,
      peerReviews: { listSharing: async () => [], usedAttachmentIds: async () => [] },
    },
    { kind: 'session', userId: reader, role: 'member' },
    'a',
  );
  return { image: image && `${image.contentType} ${image.bytes.length}`, loaded };
}

/** 約束から出す答え */
function expected({ type, reader, size, side, small, gone }: History) {
  const none = { image: null, loaded: 0 };
  if (reader === 'stranger') return none;
  if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(type)) return none;
  const chosen = small ? { type: 'image/webp', ...small } : { type, size, side };
  if (chosen.side === null || Math.max(...chosen.side) > 3000) return none;
  if (chosen.size > 700_000) return none;
  if (gone)
    return `Error: 添付ファイル a の ${small ? 'small' : 'attachments/a'} がストレージにありません`;
  return { image: `${chosen.type} ${chosen.size}`, loaded: chosen.size };
}

oracleProperty({
  id: 'viewable-image',
  owns: ['src/usecases/attachments.ts#readViewableImage'],
  law: {
    statement:
      'AI に見せる画像は、ファイルを読める人にだけ、PNG・JPEG・GIF・WebP を返す。小さくした写真があればそれを返す。70 万バイト か 1 辺 3000 ピクセルを超えるか、縦横が分からない画像は、本体を読み込まずに断る。あるはずの本体がなければ、見せられないのではなく失敗とする。',
    authority:
      'issue #520（AI のクライアントが画像を直接見られる）と、添付を読める人の決まり（readAttachment と同じ）',
    limits:
      '種類 8 × 読む人 3 × 大きさ 4 × 縦横 5 × 小さくした写真 13 通りのすべてと、本体がない場合。読む人の細かい決まりは接続口の共通テストで、MCP の結果の形は apps/api の mcp.test.ts で確かめる。',
  },
  histories,
  label: ({ type, reader, size, side, small, gone = '' }) =>
    `${type} ${reader} ${size} ${side?.join('x')} small=${small && `${small.size} ${small.side.join('x')}`}${gone}`,
  model: expected,
  driver: async (history, observe) => {
    try {
      observe('結果', await play(history));
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, model) => differs('見せる画像', '約束のとおり', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: '読めない人にも見せる',
      history: { enumerated: 'image/png stranger 1 1x1 small=null' },
      law: '約束のとおり',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: { image: 'image/png 1', loaded: 1 } })),
    },
    {
      name: '大きすぎる画像を読み込んでから断る',
      history: { enumerated: 'image/png owner 700001 1x1 small=null' },
      law: '約束のとおり',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: { image: null, loaded: 700_001 } })),
    },
  ],
});
