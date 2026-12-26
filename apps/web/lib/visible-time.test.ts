import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeDocument } from './testing/fake-document';
import { afterVisibleFor, whileVisible } from './visible-time';

describe('afterVisibleFor', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('見えたまま合わせて 5 秒たつと、1 回だけ呼ぶ', () => {
    const reached = vi.fn();
    afterVisibleFor(new FakeDocument(), 5_000, reached);

    vi.advanceTimersByTime(4_999);
    expect(reached).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(reached).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(reached).toHaveBeenCalledTimes(1);
  });

  it('隠れている間は数えず、また見えたら続きから数える', () => {
    const doc = new FakeDocument();
    const reached = vi.fn();
    afterVisibleFor(doc, 5_000, reached);

    vi.advanceTimersByTime(3_000);
    doc.hide();
    vi.advanceTimersByTime(60_000);
    expect(reached).not.toHaveBeenCalled();
    doc.show();
    vi.advanceTimersByTime(1_999);
    expect(reached).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(reached).toHaveBeenCalledTimes(1);
  });

  it('隠れた状態で始まれば、見えてから数える', () => {
    const doc = new FakeDocument('hidden');
    const reached = vi.fn();
    afterVisibleFor(doc, 5_000, reached);

    vi.advanceTimersByTime(60_000);
    expect(reached).not.toHaveBeenCalled();
    doc.show();
    vi.advanceTimersByTime(5_000);
    expect(reached).toHaveBeenCalledTimes(1);
  });

  it('見えたままの知らせが続いても数え直さず、呼んだあとに出入りしても、もう呼ばない', () => {
    const doc = new FakeDocument();
    const reached = vi.fn();
    afterVisibleFor(doc, 5_000, reached);

    vi.advanceTimersByTime(3_000);
    doc.show();
    vi.advanceTimersByTime(2_000);
    expect(reached).toHaveBeenCalledTimes(1);
    doc.hide();
    doc.show();
    vi.advanceTimersByTime(60_000);
    expect(reached).toHaveBeenCalledTimes(1);
  });

  it('返した関数で取りやめると、呼ばない', () => {
    const doc = new FakeDocument();
    const reached = vi.fn();
    const cancel = afterVisibleFor(doc, 5_000, reached);

    vi.advanceTimersByTime(4_000);
    cancel();
    doc.hide();
    doc.show();
    vi.advanceTimersByTime(60_000);
    expect(reached).not.toHaveBeenCalled();
  });
});

describe('whileVisible', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('すぐと、見えている間の一定の時間ごとと、また見えたときに呼び、隠れている間とやめたあとは呼ばない', () => {
    const doc = new FakeDocument();
    const run = vi.fn();
    const stop = whileVisible(doc, 1_000, run);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(run).toHaveBeenCalledTimes(2);
    doc.hide();
    vi.advanceTimersByTime(5_000);
    expect(run).toHaveBeenCalledTimes(2);
    doc.show();
    expect(run).toHaveBeenCalledTimes(3);
    stop();
    doc.hide();
    doc.show();
    vi.advanceTimersByTime(5_000);
    expect(run).toHaveBeenCalledTimes(3);
  });
});
