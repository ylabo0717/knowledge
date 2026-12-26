import type { UsageEvent, UsageEventRepository } from '@knowledge/core';

/** メモリーに持つ利用の記録。テストや手元の試行で使う */
export class MemoryUsageEventRepository implements UsageEventRepository {
  private readonly events = new Map<string, UsageEvent>();

  async record(event: UsageEvent): Promise<void> {
    const first = this.events.get(event.id);
    if (first === undefined) {
      this.events.set(event.id, event);
    } else if (
      first.kind === 'note_open' &&
      event.kind === 'note_open' &&
      first.userId === event.userId
    ) {
      this.events.set(event.id, { ...first, seconds: Math.max(first.seconds, event.seconds) });
    }
  }

  async deleteBefore(day: string): Promise<number> {
    const old = this.recorded().filter((event) => event.day < day);
    for (const { id } of old) this.events.delete(id);
    return old.length;
  }

  async eraseSearchWords(): Promise<number> {
    let erased = 0;
    for (const event of this.recorded()) {
      if (event.kind !== 'search' || event.q === null) continue;
      this.events.set(event.id, { ...event, q: null });
      erased++;
    }
    return erased;
  }

  /** 記録した行動を、記録した順に返す。接続口に記録を読む口はないので、テストが確かめるのに使う */
  recorded(): UsageEvent[] {
    return [...this.events.values()];
  }
}
