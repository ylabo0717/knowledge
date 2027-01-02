import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { Attachment, ImageEditing } from '../domain/attachment.js';
import type { Viewer } from '../domain/note.js';
import type {
  AttachmentRepository,
  CommentRepository,
  NoteRepository,
  ObjectStorage,
  StorageCleanupRepository,
} from '../ports/index.js';
import { deleteUnusedAttachments, findImageEditing, uploadAttachment } from './attachments.js';
import { memorySettingGroup } from './memory-setting-group.js';

/* ---------- だれが読めるか ---------- */

const viewers = {
  本人: { kind: 'session', userId: 'me', role: 'member' },
  ほかの人: { kind: 'session', userId: 'other', role: 'member' },
  管理者: { kind: 'session', userId: 'admin', role: 'admin' },
} satisfies Record<string, Viewer>;
/** ファイルをアップロードした人。残っていなければ null */
const uploaders = ['me', 'other', null] as const;

const file = (id: string, uploaderId: string): Attachment => ({
  id,
  uploaderId,
  storageKey: id,
  filename: `${id}.png`,
  contentType: 'image/png',
  size: 1,
  sha256: '',
  imageSize: null,
  createdAt: new Date('2027-01-02T10:00:00+09:00'),
});

oracleProperty({
  id: 'image-editing-reader',
  owns: ['src/usecases/attachments.ts#findImageEditing'],
  law: {
    statement:
      '編集した画像のもとの画像と編集を読めるのは、両方をアップロードした本人だけ。管理者もほかの人も、編集のない画像やなくなった画像と同じく null になり、もとの画像があることを知らせない。',
    authority: 'issue #645（元画像と編集情報は非公開にし、アクセス権に注意する）',
    limits:
      '読む人 3（本人は me、ほかの人は other）× 編集した画像のアップロードした人 3 × 編集の有無 × もとの画像のアップロードした人 3 のすべて。',
  },
  histories: (Object.keys(viewers) as (keyof typeof viewers)[]).flatMap((viewer) =>
    uploaders.flatMap((edited) =>
      [true, false].flatMap((recorded) =>
        uploaders.map((source) => ({ viewer, edited, recorded, source })),
      ),
    ),
  ),
  label: ({ viewer, edited, recorded, source }) =>
    `${viewer}・画像 ${edited}・編集 ${recorded ? 'あり' : 'なし'}・もと ${source}`,
  model: ({ viewer, edited, recorded, source }) =>
    recorded && edited === viewers[viewer].userId && source === edited
      ? { source: 'source', edit: '編集' }
      : null,
  driver: async ({ viewer, edited, recorded, source }, observe) => {
    let result: unknown;
    try {
      const files = new Map(
        Object.entries({ edited, source }).flatMap(([id, by]) => (by ? [[id, file(id, by)]] : [])),
      );
      const found = await findImageEditing(
        {
          attachments: {
            findById: async (id) => files.get(id) ?? null,
            findEdit: async (): Promise<ImageEditing | null> =>
              recorded ? { sourceId: 'source', edit: '編集' } : null,
          } satisfies Partial<AttachmentRepository> as unknown as AttachmentRepository,
        },
        viewers[viewer],
        'edited',
      );
      result = found && { source: found.source.id, edit: found.edit };
    } catch (error) {
      result = String(error);
    }
    observe('編集', result);
  },
  check: (_, trace, expected) =>
    differs('編集', '本人だけが読める', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '管理者にも返す',
      history: { enumerated: '管理者・画像 me・編集 あり・もと me' },
      law: '本人だけが読める',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: { source: 'source', edit: '編集' } })),
    },
  ],
});

/* ---------- もとの画像をいつまで残すか ---------- */

const HOUR = 60 * 60 * 1000;
/** 12 時間ごとの回の間にすること。本文に入っているのは、編集した画像だけ */
const moves = ['そのまま', '本文から外す', '本文に戻す'] as const;
/** 人に確認を頼むと、そのときの本文が原稿に残る */
const ASK = '確認を頼む';
type Move = (typeof moves)[number] | typeof ASK;
const sequences = (length: number): Move[][] =>
  length === 0
    ? [[]]
    : sequences(length - 1).flatMap((before) => moves.map((move) => [...before, move]));

oracleProperty({
  id: 'image-editing-source-kept',
  owns: ['src/usecases/attachments.ts#deleteUnusedAttachments'],
  law: {
    statement:
      '編集した画像が残っている間は、本文にないもとの画像も消さない。編集した画像が消えたら、もとの画像もそこから 24 時間たった回に消す。人に確認を頼んだときの本文にあった画像は、あとで本文から外しても消さない。',
    authority:
      'issue #645（保存して開き直したあとも編集し直せる。要らなくなった元画像は残し続けない）と、issue #235（頼んだときの原稿を読める）',
    limits:
      '12 時間ごとに 8 回の整理の間に、本文から外す・戻す・何もしないを並べたすべて。確認を頼むのは、7 回の整理の間に 1 度だけ。',
  },
  histories: [
    ...sequences(7),
    ...sequences(5).flatMap((history) =>
      [...Array(6).keys()].map((i) => history.toSpliced(i, 0, ASK)),
    ),
  ],
  label: (history) => history.join('・'),
  model: (history) => {
    // 使われていないと気づいた回。消えたら gone
    const counts = { edited: 0, source: 0 };
    const left = { edited: true, source: true };
    let inBody = true;
    let inManuscript = false;
    return ['そのまま', ...history].map((move) => {
      if (move === ASK) inManuscript = inBody;
      else if (move !== 'そのまま') inBody = move === '本文に戻す';
      const used = { edited: inBody || inManuscript, source: left.edited };
      for (const id of ['edited', 'source'] as const) {
        counts[id] = used[id] ? 0 : counts[id] + 1;
      }
      // 気づいた回を 1 と数えるので、24 時間たつのは 3 回目
      for (const id of ['edited', 'source'] as const) if (counts[id] >= 3) left[id] = false;
      return Object.entries(left).flatMap(([id, kept]) => (kept ? [id] : []));
    });
  },
  driver: async (history, observe) => {
    let result: unknown;
    try {
      const unusedSince = new Map<string, Date | null>([
        ['edited', null],
        ['source', null],
      ]);
      let inBody = true;
      let inManuscript = false;
      let now = new Date('2027-01-02T00:00:00+09:00');
      const { settingGroups } = memorySettingGroup<'siteGuide'>('siteGuide', null);
      const kept: string[][] = [];
      for (const move of ['そのまま', ...history]) {
        if (move === ASK) inManuscript = inBody;
        else if (move !== 'そのまま') inBody = move === '本文に戻す';
        await deleteUnusedAttachments({
          attachments: {
            listIds: async (after: string | null) =>
              [...unusedSince.keys()].filter((id) => after === null || id > after),
            recordUsage: async (
              { used, unused }: { used: string[]; unused: string[] },
              at: Date,
            ) => {
              for (const id of used) unusedSince.set(id, null);
              for (const id of unused) unusedSince.set(id, unusedSince.get(id) ?? at);
            },
            deleteUnused: async (ids: string[], since: Date) => {
              const due = ids.filter((id) => (unusedSince.get(id) ?? now) <= since);
              for (const id of due) unusedSince.delete(id);
              return due.length;
            },
            editSourcesAmong: async (ids: string[]) =>
              ids.filter((id) => id === 'source' && unusedSince.has('edited')),
          } as Partial<AttachmentRepository> as AttachmentRepository,
          notes: {
            usedAttachmentIds: async (ids: string[]) =>
              ids.filter((id) => id === 'edited' && inBody),
          } as Partial<NoteRepository> as NoteRepository,
          comments: {
            usedAttachmentIds: async () => [],
          } as Partial<CommentRepository> as CommentRepository,
          settingGroups,
          peerReviews: {
            listSharing: async () => [],
            usedAttachmentIds: async (ids: string[]) =>
              ids.filter((id) => id === 'edited' && inManuscript),
          },
          clock: { now: () => now },
        });
        kept.push([...unusedSince.keys()]);
        now = new Date(now.getTime() + 12 * HOUR);
      }
      result = kept;
    } catch (error) {
      result = String(error);
    }
    observe('残る画像', result);
  },
  check: (_, trace, expected) =>
    differs('残る画像', 'もとの画像は編集した画像と一緒に残る', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '編集した画像より先に、もとの画像が消える',
      history: { enumerated: Array.from({ length: 7 }, () => 'そのまま').join('・') },
      law: 'もとの画像は編集した画像と一緒に残る',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: Array.from({ length: 8 }, () => ['edited']) })),
    },
  ],
});

/* ---------- 1 人の合計の上限 ---------- */

/** 送るファイル（2 バイト） */
const sent = Uint8Array.from([0x61, 0x62]);
/** 添える編集と、JSON にした文字数 */
const edits = { なし: 0, '': 2, 矢印: 4 };
const range = (length: number) => Array.from({ length }, (_, i) => i);

oracleProperty({
  id: 'image-editing-quota',
  owns: ['src/usecases/attachments.ts#uploadAttachment'],
  law: {
    statement:
      'いま残っている分に、送るファイルと添えた編集を足して上限を超えるなら、何も置かずに断り、いまの合計と上限を返す。ちょうど上限までと、上限がないときは置く。',
    authority: 'issue #645（編集の内容も保存するので、1 人の合計の上限に数える）',
    limits:
      '残っている分 0〜3 × 添えた編集 3（なし・2 文字・4 文字）× 上限 0〜10 と上限なしのすべて。',
  },
  histories: range(4).flatMap((used) =>
    (Object.keys(edits) as (keyof typeof edits)[]).flatMap((edit) =>
      [...range(11), null].map((total) => ({ used, edit, total })),
    ),
  ),
  label: ({ used, edit, total }) => `残り ${used}・編集「${edit}」・上限 ${total ?? 'なし'}`,
  model: ({ used, edit, total }) =>
    total !== null && used + sent.length + edits[edit] > total
      ? { result: { kind: 'over_quota', usedBytes: used, limit: total }, stored: 0 }
      : { result: 'uploaded', stored: 1 },
  driver: async ({ used, edit, total }, observe) => {
    let value: unknown;
    try {
      let stored = 0;
      const result = await uploadAttachment(
        {
          attachments: {
            uploadedBytes: async () => used,
            create: async () => true,
          } satisfies Partial<AttachmentRepository> as unknown as AttachmentRepository,
          storage: {
            put: async () => {
              stored += 1;
            },
          } as unknown as ObjectStorage,
          storageCleanups: {
            reserve: async () => {},
          } satisfies Partial<StorageCleanupRepository> as unknown as StorageCleanupRepository,
          ids: { newId: () => 'new' },
          clock: { now: () => new Date('2027-01-02T10:00:00+09:00') },
        },
        viewers.本人,
        {
          filename: 'a.txt',
          bytes: sent,
          ...(edit !== 'なし' && { editing: { sourceId: 'source', edit } }),
        },
        () => '',
        { image: 2, file: 2, total },
      );
      value = { result: result.kind === 'uploaded' ? result.kind : result, stored };
    } catch (error) {
      value = String(error);
    }
    observe('結果', value);
  },
  check: (_, trace, expected) =>
    differs('結果', '添えた編集も合計の上限に数える', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '編集を数えずに置く',
      history: { enumerated: '残り 0・編集「矢印」・上限 2' },
      law: '添えた編集も合計の上限に数える',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: { result: 'uploaded', stored: 1 } })),
    },
  ],
});
