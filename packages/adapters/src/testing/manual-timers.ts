import type { Timers } from '../timers.js';

/**
 * テストが手で進める時計とタイマー。advance を呼ぶまで時刻は進まず、タイマーも鳴らない
 */
export class ManualTimers implements Timers {
  private time = 0;
  private nextId = 1;
  private readonly pending = new Map<number, { at: number; callback: () => void }>();
  private readonly armedWaiters: (() => void)[] = [];

  now(): number {
    return this.time;
  }

  setTimeout(callback: () => void, ms: number): number {
    const id = this.nextId++;
    this.pending.set(id, { at: this.time + ms, callback });
    for (const wake of this.armedWaiters.splice(0)) wake();
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.pending.delete(handle as number);
  }

  /** 鳴っていないタイマーが 1 つ仕掛けられるまで待つ（worker スレッドを受け取ってからタイマーを仕掛ける実装を待つ） */
  async armed(): Promise<void> {
    while (this.pending.size === 0) {
      await new Promise<void>((resolve) => this.armedWaiters.push(resolve));
    }
  }

  /** 時刻を ms 進め、その時刻までに鳴るタイマーを早い順に鳴らす */
  advance(ms: number): void {
    this.time += ms;
    const due = [...this.pending]
      .filter(([, t]) => t.at <= this.time)
      .sort(([, a], [, b]) => a.at - b.at);
    for (const [id, { callback }] of due) {
      this.pending.delete(id);
      callback();
    }
  }
}
