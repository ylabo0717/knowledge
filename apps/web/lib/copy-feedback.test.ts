import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyFeedback, isPlainClick, showOnCopyButton, showOnHeadingLink } from './copy-feedback';

const COPIED = 'コピーしました';
const FAILED = 'コピーできませんでした';

/** コピーのボタンの代わり。文字と data-* だけを持つ */
const button = (label = 'コピー') => ({
  textContent: label as string | null,
  dataset: {} as DOMStringMap,
});

describe('copyFeedback', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('結果を出し、決めた時間がたつと「コピー」に戻す', () => {
    const { show } = copyFeedback(2_000, () => {}, showOnCopyButton);
    const b = button();
    show(b, COPIED);
    expect(b.textContent).toBe('コピーしました');
    expect(b.dataset.copied).toBe('');
    vi.advanceTimersByTime(1_999);
    expect(b.textContent).toBe('コピーしました');
    vi.advanceTimersByTime(1);
    expect(b.textContent).toBe('コピー');
    expect(b.dataset.copied).toBeUndefined();
  });

  it('結果を読み上げに渡し、「コピー」に戻すときは空にする（戻ったことは読み上げない）', () => {
    const announced: string[] = [];
    const { show } = copyFeedback(2_000, (text) => announced.push(text), showOnCopyButton);
    show(button(), FAILED);
    vi.advanceTimersByTime(2_000);
    expect(announced).toEqual(['コピーできませんでした', '']);
  });

  it('読み上げは 1 つを共有する。別のボタンを続けて押しても結果を毎回渡し、空にするのは最後に押してから数える', () => {
    const announced: string[] = [];
    const { show } = copyFeedback(2_000, (text) => announced.push(text), showOnCopyButton);
    show(button(), COPIED);
    vi.advanceTimersByTime(1_900);
    show(button(), COPIED);
    vi.advanceTimersByTime(1_999);
    expect(announced).toEqual(['コピーしました', 'コピーしました']);
    vi.advanceTimersByTime(1);
    expect(announced).toEqual(['コピーしました', 'コピーしました', '']);
  });

  it('コピーできなければ「コピーできませんでした」を出す', () => {
    const b = button();
    copyFeedback(2_000, () => {}, showOnCopyButton).show(b, FAILED);
    expect(b.textContent).toBe('コピーできませんでした');
  });

  it('続けて押したら、前に押したときのタイマーでは戻さず、最後に押してから数える', () => {
    const { show } = copyFeedback(2_000, () => {}, showOnCopyButton);
    const b = button();
    show(b, COPIED);
    vi.advanceTimersByTime(1_500);
    show(b, COPIED);
    vi.advanceTimersByTime(500);
    expect(b.textContent).toBe('コピーしました');
    expect(b.dataset.copied).toBe('');
    vi.advanceTimersByTime(1_500);
    expect(b.textContent).toBe('コピー');
  });

  it('ボタンごとに別に数える', () => {
    const { show } = copyFeedback(2_000, () => {}, showOnCopyButton);
    const a = button();
    const b = button();
    show(a, COPIED);
    vi.advanceTimersByTime(1_500);
    show(b, COPIED);
    vi.advanceTimersByTime(500);
    expect(a.textContent).toBe('コピー');
    expect(b.textContent).toBe('コピーしました');
  });

  it('ボタンの文字が「コピー」でなくても、決めた時間がたつとそのボタンの元の文字に戻す', () => {
    const { show } = copyFeedback(2_000, () => {}, showOnCopyButton);
    const b = button('画像をコピー');
    show(b, COPIED);
    vi.advanceTimersByTime(1_000);
    show(b, FAILED);
    expect(b.textContent).toBe('コピーできませんでした');
    vi.advanceTimersByTime(2_000);
    expect(b.textContent).toBe('画像をコピー');
  });

  it('見出しのリンクでは中身（アイコン）を変えず、結果の文言を data-copied に入れ、決めた時間がたつと外す', () => {
    const { show } = copyFeedback(2_000, () => {}, showOnHeadingLink);
    const link = { textContent: '', dataset: {} as DOMStringMap };
    show(link, 'リンクをコピーしました');
    expect(link.dataset.copied).toBe('リンクをコピーしました');
    expect(link.textContent).toBe('');
    vi.advanceTimersByTime(1_500);
    show(link, FAILED);
    vi.advanceTimersByTime(1_999);
    expect(link.dataset.copied).toBe('コピーできませんでした');
    vi.advanceTimersByTime(1);
    expect(link.dataset.copied).toBeUndefined();
  });

  it('止めると、結果を出している先をすべてすぐ元に戻し、読み上げを空にして、タイマーを残さない', () => {
    const announced: string[] = [];
    const feedback = copyFeedback(2_000, (text) => announced.push(text), showOnCopyButton);
    const a = button();
    const b = button('画像をコピー');
    feedback.show(a, COPIED);
    feedback.show(b, FAILED);
    feedback.stop();
    expect([a.textContent, b.textContent]).toEqual(['コピー', '画像をコピー']);
    expect(announced).toEqual([COPIED, FAILED, '']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('結果を出していないときに止めても、読み上げを動かさない', () => {
    const announced: string[] = [];
    const feedback = copyFeedback(2_000, (text) => announced.push(text), showOnCopyButton);
    feedback.show(button(), COPIED);
    vi.advanceTimersByTime(2_000);
    feedback.stop();
    expect(announced).toEqual([COPIED, '']);
  });
});

describe('isPlainClick', () => {
  const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };

  it('修飾キーなしで主のボタンを押したときだけ、画面が受け持つ', () => {
    expect(isPlainClick(click)).toBe(true);
  });

  it('修飾キー付きや主でないボタンはブラウザーに任せる（新しいタブで開くなど）', () => {
    for (const other of [
      { metaKey: true },
      { ctrlKey: true },
      { shiftKey: true },
      { altKey: true },
      { button: 1 },
    ]) {
      expect(isPlainClick({ ...click, ...other })).toBe(false);
    }
  });
});
