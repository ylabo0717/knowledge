import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { measureAttention } from './attention';
import { FakeDocument } from './testing/fake-document';

const act = (doc: FakeDocument, type = 'scroll') => doc.dispatchEvent(new Event(type));

describe('measureAttention', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('前面にある時間を数え、離れるたびに合計を渡す。隠れている間は数えない', () => {
    const doc = new FakeDocument();
    const left: number[] = [];
    const stop = measureAttention(doc, (ms) => left.push(ms));
    vi.advanceTimersByTime(20_000);
    doc.hide();
    vi.advanceTimersByTime(500_000);
    doc.show();
    vi.advanceTimersByTime(5_000);
    doc.hide();
    expect(left).toEqual([20_000, 25_000]);
    expect(stop()).toBe(25_000);
  });

  it('最後の操作から 60 秒を過ぎたら、次の操作まで数えない', () => {
    const doc = new FakeDocument();
    const stop = measureAttention(doc, () => {});
    vi.advanceTimersByTime(40_000);
    act(doc);
    // 操作から 60 秒までの 100 秒を数え、残りの 540 秒は数えない
    vi.advanceTimersByTime(600_000);
    act(doc, 'keydown');
    vi.advanceTimersByTime(10_000);
    expect(stop()).toBe(110_000);
  });

  it('隠れた状態で始まれば、見えてから数える', () => {
    const doc = new FakeDocument('hidden');
    const stop = measureAttention(doc, () => {});
    vi.advanceTimersByTime(30_000);
    act(doc);
    doc.show();
    vi.advanceTimersByTime(3_000);
    expect(stop()).toBe(3_000);
  });

  it('やめたあとは、離れても知らせない', () => {
    const doc = new FakeDocument();
    const left = vi.fn();
    const stop = measureAttention(doc, left);
    stop();
    doc.hide();
    expect(left).not.toHaveBeenCalled();
  });
});
