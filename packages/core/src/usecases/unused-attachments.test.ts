import { describe, expect, it } from 'vitest';
import type { AttachmentRepository, CommentRepository, NoteRepository } from '../ports/index.js';
import { deleteUnusedAttachments } from './attachments.js';
import { memorySettingGroup } from './memory-setting-group.js';

const start = new Date('2026-12-24T10:00:00+09:00');
const HOUR = 60 * 60_000;

/** ids のファイルと、使っているノート・コメント・案内・人に確認を頼んだ原稿をメモリーに持つ依存。後の 4 つはテストが書き換える */
function setup(ids: string[]) {
  const files = new Map<string, Date | null>(ids.map((id) => [id, null]));
  const inNotes = new Set<string>();
  const inComments = new Set<string>();
  const inManuscripts = new Set<string>();
  /** 編集した画像の ID と、もとの画像の ID */
  const edited = new Map<string, string>();
  const { settingGroups, state: siteGuide } = memorySettingGroup<'siteGuide'>('siteGuide', null);
  let now = start;
  const deps = {
    attachments: {
      listIds: async (after, limit) =>
        [...files.keys()]
          .toSorted()
          .filter((id) => after === null || id > after)
          .slice(0, limit),
      recordUsage: async ({ used, unused }, at) => {
        for (const id of used) files.set(id, null);
        for (const id of unused) files.set(id, files.get(id) ?? at);
      },
      deleteUnused: async (targets, since) => {
        const due = targets.filter((id) => {
          const unusedSince = files.get(id) ?? null;
          return unusedSince !== null && unusedSince <= since;
        });
        for (const id of due) {
          files.delete(id);
          edited.delete(id);
        }
        return due.length;
      },
      editSourcesAmong: async (asked) => asked.filter((id) => [...edited.values()].includes(id)),
    } satisfies Partial<AttachmentRepository> as unknown as AttachmentRepository,
    notes: {
      usedAttachmentIds: async (asked: string[]) => asked.filter((id) => inNotes.has(id)),
    } as unknown as NoteRepository,
    comments: {
      usedAttachmentIds: async (asked: string[]) => asked.filter((id) => inComments.has(id)),
    } as unknown as CommentRepository,
    settingGroups,
    peerReviews: {
      listSharing: async () => [],
      usedAttachmentIds: async (asked: string[]) => asked.filter((id) => inManuscripts.has(id)),
    },
    clock: { now: () => now },
  };
  /** start から hours 時間後にジョブを走らせ、消した数を返す */
  const runAt = (hours: number) => {
    now = new Date(start.getTime() + hours * HOUR);
    return deleteUnusedAttachments(deps);
  };
  return { deps, files, inNotes, inComments, inManuscripts, edited, siteGuide, runAt };
}

describe('deleteUnusedAttachments', () => {
  it('ノートにもコメントにも使われないまま 24 時間たったファイルだけを消す', async () => {
    const s = setup(['a-comment', 'a-note', 'a-unused']);
    s.inNotes.add('a-note');
    s.inComments.add('a-comment');
    expect(await s.runAt(0)).toBe(0);
    expect(await s.runAt(23)).toBe(0);
    expect(await s.runAt(24)).toBe(1);
    expect([...s.files.keys()]).toEqual(['a-comment', 'a-note']);
    expect(await s.runAt(48)).toBe(0);
  });

  it('下書きから外しても、人に確認を頼んだ原稿が使う間は消さない', async () => {
    const s = setup(['a-shared']);
    s.inNotes.add('a-shared');
    await s.runAt(0);
    s.inManuscripts.add('a-shared');
    s.inNotes.clear();
    await s.runAt(1);
    expect(await s.runAt(48)).toBe(0);
    s.inManuscripts.clear();
    await s.runAt(49);
    expect(await s.runAt(73)).toBe(1);
  });

  it('「このサイトについて」が使うファイルは消さず、外すと 24 時間後に消す', async () => {
    const id = '018f0000-0000-7000-8000-000000000001';
    const s = setup([id]);
    const files = [{ attachmentId: id, writerId: 'u-1' }];
    const ja = { markdown: `![図](/files/${id}/a.png)`, html: '', updatedAt: '' };
    s.siteGuide.stored = { texts: { ja }, files };
    await s.runAt(0);
    expect(await s.runAt(24)).toBe(0);
    s.siteGuide.stored = { texts: {}, files };
    expect(await s.runAt(25)).toBe(0);
    expect(await s.runAt(49)).toBe(1);
  });

  it('調べている途中で案内に入れたファイルも、まだ調べていなければ消さない', async () => {
    const id = '018f0000-0000-7000-8000-000000000001';
    const s = setup([...Array.from({ length: 5000 }, (_, i) => `0-${i}`), id]);
    await s.runAt(0);
    const { deleteUnused } = s.deps.attachments;
    s.deps.attachments.deleteUnused = async (...args) => {
      const ja = { markdown: `![図](/files/${id}/a.png)`, html: '', updatedAt: '' };
      s.siteGuide.stored = { texts: { ja }, files: [{ attachmentId: id, writerId: 'u-1' }] };
      return deleteUnused(...args);
    };
    expect(await s.runAt(24)).toBe(5000);
    expect([...s.files.keys()]).toEqual([id]);
  });

  it('編集した画像が残る間は、もとの画像も消さず、編集した画像を消してから 24 時間後に消す', async () => {
    const s = setup(['a-original', 'b-edited']);
    s.edited.set('b-edited', 'a-original');
    s.inNotes.add('b-edited');
    await s.runAt(0);
    expect(await s.runAt(24)).toBe(0);
    s.inNotes.clear();
    await s.runAt(25);
    expect(await s.runAt(49)).toBe(1);
    expect([...s.files.keys()]).toEqual(['a-original']);
    expect(await s.runAt(50)).toBe(0);
    expect(await s.runAt(74)).toBe(1);
  });

  it('使われなくなってから 24 時間を数え、その間にまた使われたら消さない', async () => {
    const s = setup(['a-1', 'a-2']);
    s.inNotes.add('a-1').add('a-2');
    await s.runAt(0);
    s.inNotes.clear();
    expect(await s.runAt(100)).toBe(0);
    s.inComments.add('a-2');
    expect(await s.runAt(110)).toBe(0);
    s.inComments.clear();
    expect(await s.runAt(124)).toBe(1);
    expect([...s.files.keys()]).toEqual(['a-2']);
    expect(await s.runAt(148)).toBe(1);
  });

  it('1 回に調べる数より多くても、すべてのファイルを調べる', async () => {
    const ids = Array.from({ length: 12_000 }, (_, i) => `a-${String(i).padStart(5, '0')}`);
    const s = setup(ids);
    s.inNotes.add('a-00000').add('a-06000').add('a-11999');
    await s.runAt(0);
    expect(await s.runAt(24)).toBe(11_997);
    expect([...s.files.keys()]).toEqual(['a-00000', 'a-06000', 'a-11999']);
  });
});
