import type {
  DailyViewTotals,
  DayPeriod,
  NoteRollup,
  NoteView,
  NoteViewRepository,
  NoteViewTotals,
  PeriodViewTotals,
  ReadNote,
} from '@knowledge/core';

/** ノートと日の組ごとの集計 */
interface DailyStat extends DailyViewTotals {
  noteId: string;
  ownerId: string;
  /** その日に初めて画面で読んだ人の数 */
  firstReaders: number;
  /** その日に画面で読んだ回数 */
  views: number;
}

/** メモリーに持つ閲覧の記録と集計。テストや手元の試行で使う */
export class MemoryNoteViewRepository implements NoteViewRepository {
  /** ノート・閲覧者・日・経路の組ごとの、最初の記録と、記録した回数（集計には画面の分だけを使う） */
  private readonly views = new Map<string, NoteView & { times: number }>();
  private rollupStartedAt: Date | null = null;
  /** ノートと日の組ごとの集計 */
  private readonly stats = new Map<string, DailyStat>();
  /** 人ごとの、既読のノートの ID と、まとめて既読にしたときのまとまり（画面で読んだものは null） */
  private readonly reads = new Map<string, Map<string, string | null>>();

  async record(view: NoteView): Promise<void> {
    const key = JSON.stringify([view.noteId, view.viewerId, view.day, view.channel]);
    const { times, ...first } = this.views.get(key) ?? { ...view, times: 0 };
    this.views.set(key, { ...first, times: times + 1 });
  }

  async markRead(userId: string, noteId: string): Promise<void> {
    this.readsOf(userId).set(noteId, null);
  }

  async markAllRead(userId: string, noteIds: string[], batchId: string): Promise<number> {
    const reads = this.readsOf(userId);
    for (const noteId of noteIds) if (!reads.has(noteId)) reads.set(noteId, batchId);
    return [...reads.values()].filter((batch) => batch === batchId).length;
  }

  async undoReadAll(userId: string, batchId: string): Promise<void> {
    const reads = this.readsOf(userId);
    for (const [noteId, batch] of reads) if (batch === batchId) reads.delete(noteId);
  }

  private readsOf(userId: string) {
    const reads = this.reads.get(userId) ?? new Map<string, string | null>();
    this.reads.set(userId, reads);
    return reads;
  }

  async readNoteIds(userId: string): Promise<string[]> {
    return [...this.readsOf(userId).keys()];
  }

  async openedNoteIds(userId: string, noteIds: string[]): Promise<string[]> {
    return noteIds.filter((id) => this.readsOf(userId).get(id) === null);
  }

  async deleteBefore(day: string): Promise<number> {
    const old = [...this.views].filter(([, view]) => view.day < day);
    for (const [key] of old) this.views.delete(key);
    return old.length;
  }

  async removeAll(noteId: string): Promise<void> {
    for (const [key, view] of this.views) if (view.noteId === noteId) this.views.delete(key);
    for (const [key, stat] of this.stats) if (stat.noteId === noteId) this.stats.delete(key);
    for (const noteIds of this.reads.values()) noteIds.delete(noteId);
  }

  async changeOwner(noteId: string, ownerId: string): Promise<void> {
    for (const [key, view] of this.views) {
      if (view.noteId === noteId) this.views.set(key, { ...view, ownerId });
    }
  }

  async rollup(days: string[], startedAt: Date): Promise<void> {
    if (days.length === 0 || (this.rollupStartedAt && this.rollupStartedAt > startedAt)) return;
    const fresh = new Map<string, DailyStat>();
    for (const { noteId, ownerId, viewerId, day, channel, times } of this.views.values()) {
      if (!days.includes(day)) continue;
      const key = JSON.stringify([noteId, day]);
      const stat = fresh.get(key) ?? {
        noteId,
        ownerId,
        day,
        readers: 0,
        firstReaders: 0,
        views: 0,
        aiReferences: 0,
      };
      // 記録は経路ごとに閲覧者で 1 つなので、画面の記録の数がその日に読んだ人の数
      if (channel === 'web') {
        stat.readers++;
        stat.views += times;
        if (!this.readBefore(noteId, viewerId, day)) stat.firstReaders++;
      } else stat.aiReferences++;
      fresh.set(key, stat);
    }
    for (const [key, stat] of fresh) this.stats.set(key, stat);
    this.rollupStartedAt = startedAt;
  }

  /** day の前の日までに、画面で読んだ記録があるか */
  private readBefore(noteId: string, viewerId: string, day: string): boolean {
    return [...this.views.values()].some(
      (v) => v.noteId === noteId && v.viewerId === viewerId && v.channel === 'web' && v.day < day,
    );
  }

  async ownerDailyTotals(ownerId: string, since: string): Promise<DailyViewTotals[]> {
    const days = new Map<string, { readers: Set<string>; aiReferences: number }>();
    for (const view of this.views.values()) {
      if (view.ownerId !== ownerId || view.viewerId === ownerId || view.day < since) continue;
      const total = days.get(view.day) ?? { readers: new Set(), aiReferences: 0 };
      if (view.channel === 'web') total.readers.add(view.viewerId);
      else total.aiReferences++;
      days.set(view.day, total);
    }
    return [...days].map(([day, { readers, aiReferences }]) => ({
      day,
      readers: readers.size,
      aiReferences,
    }));
  }

  async noteTotals(noteIds: string[], today: string): Promise<NoteRollup> {
    const totals = new Map<string, NoteViewTotals>();
    for (const stat of this.stats.values()) {
      if (!noteIds.includes(stat.noteId)) continue;
      const sum = totals.get(stat.noteId) ?? {
        readers: 0,
        readersToday: 0,
        views: 0,
        aiReferences: 0,
      };
      totals.set(stat.noteId, {
        readers: sum.readers + stat.firstReaders,
        readersToday: sum.readersToday + (stat.day === today ? stat.firstReaders : 0),
        views: sum.views + stat.views,
        aiReferences: sum.aiReferences + stat.aiReferences,
      });
    }
    return { totals, rollupStartedAt: this.rollupStartedAt };
  }

  async periodTotals(noteIds: string[], { from, to }: DayPeriod): Promise<PeriodViewTotals> {
    const all = new Set<string>();
    const byNote = new Map<string, Set<string>>();
    let aiReferences = 0;
    for (const { noteId, ownerId, viewerId, day, channel } of this.views.values()) {
      if (!noteIds.includes(noteId) || viewerId === ownerId || day < from || day > to) continue;
      if (channel === 'web') {
        all.add(viewerId);
        byNote.set(noteId, (byNote.get(noteId) ?? new Set()).add(viewerId));
      } else aiReferences++;
    }
    return {
      readers: all.size,
      aiReferences,
      readersByNote: new Map([...byNote].map(([noteId, viewers]) => [noteId, viewers.size])),
    };
  }

  async listReadNotes(period: DayPeriod): Promise<ReadNote[]> {
    const read = new Map<string, { ownerId: string; viewers: Set<string> }>();
    for (const { noteId, ownerId, viewerId } of this.webViews(period)) {
      const { viewers } = read.get(noteId) ?? { viewers: new Set() };
      read.set(noteId, { ownerId, viewers: viewers.add(viewerId) });
    }
    return [...read].map(([noteId, { ownerId, viewers }]) => ({
      noteId,
      ownerId,
      readers: viewers.size,
    }));
  }

  /** period の日の、持ち主のほかの人の、画面での閲覧の記録 */
  private webViews({ from, to }: DayPeriod): NoteView[] {
    return [...this.views.values()].filter(
      (v) => v.channel === 'web' && v.viewerId !== v.ownerId && v.day >= from && v.day <= to,
    );
  }

  /** 記録した閲覧を、記録した順に返す。接続口に記録を読む口はないので、テストが確かめるのに使う */
  recorded(): NoteView[] {
    return [...this.views.values()].map(({ times: _, ...view }) => view);
  }
}
