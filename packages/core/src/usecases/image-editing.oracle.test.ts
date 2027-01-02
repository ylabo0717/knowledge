import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { Attachment, ImageEditing } from '../domain/attachment.js';
import type { Viewer } from '../domain/note.js';
import type { AttachmentRepository, CommentRepository, NoteRepository } from '../ports/index.js';
import { deleteUnusedAttachments, findImageEditing } from './attachments.js';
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
const sequences = (length: number): (typeof moves)[number][][] =>
  length === 0
    ? [[]]
    : sequences(length - 1).flatMap((before) => moves.map((move) => [...before, move]));

oracleProperty({
  id: 'image-editing-source-kept',
  owns: ['src/usecases/attachments.ts#deleteUnusedAttachments'],
  law: {
    statement:
      '編集した画像が残っている間は、本文にないもとの画像も消さない。編集した画像が消えたら、もとの画像もそこから 24 時間たった回に消す。',
    authority:
      'issue #645（保存して開き直したあとも編集し直せる。要らなくなった元画像は残し続けない）',
    limits: '12 時間ごとに 8 回の整理の間に、本文から外す・戻す・何もしないを並べたすべて。',
  },
  histories: sequences(7),
  label: (history) => history.join('・'),
  model: (history) => {
    // 使われていないと気づいた回。消えたら gone
    const counts = { edited: 0, source: 0 };
    const left = { edited: true, source: true };
    let inBody = true;
    return ['そのまま', ...history].map((move) => {
      if (move !== 'そのまま') inBody = move === '本文に戻す';
      const used = { edited: inBody, source: left.edited };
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
      let now = new Date('2027-01-02T00:00:00+09:00');
      const { settingGroups } = memorySettingGroup<'siteGuide'>('siteGuide', null);
      const kept: string[][] = [];
      for (const move of ['そのまま', ...history]) {
        if (move !== 'そのまま') inBody = move === '本文に戻す';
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
