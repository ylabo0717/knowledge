// @vitest-environment jsdom
import { IMAGE_MAX_BYTES } from '@knowledge/contract';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// jsdom には canvas がないので、画像を開く・描く・書き出す所は偽物にする
const { openImage, exportImage, drawEdits } = vi.hoisted(() => ({
  openImage: vi.fn(),
  exportImage: vi.fn(),
  drawEdits: vi.fn(),
}));
vi.mock('../../lib/image-canvas', () => ({
  openImage,
  exportImage,
  drawEdits,
  loadLabelFont: async () => false,
}));

import { WithMessages } from '../../i18n/testing';
import type { EditHistory, Picture } from '../../lib/image-edit';
import { PhotoDialog } from './photo-dialog';

let root: Root;
let container: HTMLElement;
const onSave = vi.fn<(file: File) => string | null>(() => null);
const onClose = vi.fn();
const onEdit = vi.fn<(history: EditHistory | null) => void>();
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  // 作ったイベントには、押さえておけるポインターがない
  vi.spyOn(Element.prototype, 'setPointerCapture').mockReturnValue();
  // 画像と同じ大きさで画面に出ていることにする
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 300));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

/** 400×300 の画像を開く。type は、API が中身で見分けた種類 */
const open = (
  url = '/files/01/%E7%94%BB%E9%9D%A2.png',
  type = 'image/png',
  initial: EditHistory | null = null,
) => {
  openImage.mockResolvedValue({ source: new Image(), type, width: 400, height: 300 });
  return show(url, initial);
};
const show = (url: string, initial: EditHistory | null = null) =>
  act(async () =>
    root.render(
      <WithMessages>
        <PhotoDialog
          url={url}
          initial={initial}
          onEdit={onEdit}
          onSave={onSave}
          onClose={onClose}
          finalFocus={() => null}
        />
      </WithMessages>,
    ),
  );
const button = (name: string) => {
  const found = [...document.querySelectorAll('button')].find(
    (b) => b.getAttribute('aria-label') === name || b.textContent === name,
  );
  if (found === undefined) throw new Error(`「${name}」のボタンがない`);
  return found;
};
const press = (name: string) => act(async () => button(name).click());
const alertText = () => document.querySelector('[role="alert"]')?.textContent;
const pointer = (type: string, clientX: number, clientY: number) =>
  act(async () => {
    const canvas = document.querySelector('canvas');
    if (!canvas) throw new Error('編集する画像がない');
    canvas.dispatchEvent(
      new PointerEvent(type, { bubbles: true, isPrimary: true, button: 0, clientX, clientY }),
    );
  });
/** 画像の上を引いて、選んであるツールで 1 つ編集する */
const drag = async () => {
  await pointer('pointerdown', 10, 10);
  await pointer('pointerup', 110, 90);
};
/** いま描いてあるもの */
const picture = (): Picture => drawEdits.mock.lastCall?.[2];
const drawn = () => picture().shapes.length + picture().labels.length;
/** 描いてある印 */
const labels = () => picture().labels.map(({ text, at }) => [text, at.x, at.y]);
/** 押して、動かさずに離す */
const tap = async (x: number, y: number) => {
  await pointer('pointerdown', x, y);
  await pointer('pointerup', x, y);
  await pointer('click', x, y);
};
const key = (init: KeyboardEventInit) =>
  act(async () => {
    document
      .querySelector('[role="dialog"]')
      ?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  });

describe('編集した画像を確定する', () => {
  it('もとの名前を引き継いだファイルを渡す', async () => {
    await open();
    expect(button('変更を反映').ariaDisabled).toBe('true');
    await drag();
    exportImage.mockResolvedValue(new Blob(['edited'], { type: 'image/png' }));
    await press('変更を反映');
    const [file] = onSave.mock.lastCall ?? [];
    expect([file?.name, file?.type]).toEqual(['画面.png', 'image/png']);
  });

  it('ブラウザーが元の種類で書き出せなければ、拡張子を書き出した種類に合わせる', async () => {
    await open('/files/01/a.b.webp', 'image/webp');
    await drag();
    exportImage.mockResolvedValue(new Blob(['edited'], { type: 'image/png' }));
    await press('変更を反映');
    const [file] = onSave.mock.lastCall ?? [];
    expect([file?.name, file?.type]).toEqual(['a.b.png', 'image/png']);
  });

  it('アップロードの上限ちょうどまでは渡し、超えたらわけを出して編集を残す', async () => {
    const sized = (size: number) => {
      const blob = new Blob([], { type: 'image/png' });
      Object.defineProperty(blob, 'size', { value: size });
      return blob;
    };
    await open();
    await press('枠');
    await drag();
    exportImage.mockResolvedValue(sized(IMAGE_MAX_BYTES + 1));
    await press('変更を反映');
    expect(onSave).not.toHaveBeenCalled();
    expect(alertText()).toContain('編集した画像のサイズが大きすぎます');
    expect(drawn()).toBe(1);
    exportImage.mockResolvedValue(sized(IMAGE_MAX_BYTES));
    await press('変更を反映');
    expect(onSave).toHaveBeenCalledOnce();
  });

  it('本文に入れられなければ、閉じずにわけを出し、もう一度押せる', async () => {
    await open();
    await press('枠');
    await drag();
    exportImage.mockResolvedValue(new Blob(['edited'], { type: 'image/png' }));
    onSave.mockReturnValueOnce('ほかの人が編集しています');
    await press('変更を反映');
    expect(alertText()).toContain('ほかの人が編集しています');
    expect(onClose).not.toHaveBeenCalled();
    expect(drawn()).toBe(1);
    await press('変更を反映');
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(alertText()).toBeUndefined();
  });

  it('書き出せなければわけを出し、もう一度押せる', async () => {
    await open();
    await drag();
    exportImage.mockResolvedValue(null);
    await press('変更を反映');
    expect(onSave).not.toHaveBeenCalled();
    expect(alertText()).toContain('編集した画像を作成できませんでした');
    expect(button('変更を反映').ariaDisabled).toBeNull();
  });

  it('書き出している間に破棄したら、あとで書き出せても渡さない', async () => {
    await open();
    await drag();
    let finish = (_: Blob) => {};
    exportImage.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await press('変更を反映');
    await press('キャンセル');
    expect(onClose).not.toHaveBeenCalled();
    await press('破棄する');
    expect(onClose).toHaveBeenCalledOnce();
    await act(async () => finish(new Blob(['edited'], { type: 'image/png' })));
    expect(onSave).not.toHaveBeenCalled();
  });
});

it('Ctrl+Z で編集を取り消し、Ctrl+Shift+Z と Ctrl+Y でやり直す', async () => {
  await open();
  await press('枠');
  await drag();
  await drag();
  expect(drawn()).toBe(2);
  await key({ key: 'z', ctrlKey: true });
  await key({ key: 'z', ctrlKey: true });
  expect(drawn()).toBe(0);
  await key({ key: 'Z', ctrlKey: true, shiftKey: true });
  expect(drawn()).toBe(1);
  await key({ key: 'y', ctrlKey: true });
  expect(drawn()).toBe(2);
});

it.each([
  [{ reason: 'unreadable' }, 'この画像を読み込めませんでした'],
  [{ reason: 'animated' }, '静止画になるため'],
  [{ reason: 'unsupported' }, '編集できるのは PNG・JPEG・WebP です'],
  [{ reason: 'tooLarge', width: 20000, height: 30000 }, '20000 × 30000 ピクセル'],
])('編集できない画像（%o）は、わけを出して確定させない', async (failure, message) => {
  openImage.mockResolvedValue(failure);
  await show('/files/01/a.png');
  expect(alertText()?.replaceAll(',', '')).toContain(message);
  expect(document.querySelector('canvas')).toBeNull();
  expect(button('変更を反映').ariaDisabled).toBe('true');
});

it('編集するたびに渡し、渡した編集で開くと続きから編集できる。すべて取り消したら、編集がないことを渡す', async () => {
  await open();
  await press('枠');
  await drag();
  const history = onEdit.mock.lastCall?.[0] ?? null;
  expect(history?.edits).toHaveLength(1);
  await act(async () => root.unmount());
  root = createRoot(container);
  await open(undefined, undefined, history);
  expect(drawn()).toBe(1);
  expect(button('変更を反映').ariaDisabled).not.toBe('true');
  await key({ key: 'z', ctrlKey: true });
  expect(onEdit).toHaveBeenLastCalledWith(null);
});

it('モザイクを選んだら描き始める前に注意を示す', async () => {
  await open();
  await press('モザイク');
  expect(document.body.textContent).toContain('モザイクがかかるのは、編集した画像だけです');
});

it('原寸で確認する間は指を動かしても描き足さず、戻ってから編集できる', async () => {
  await open();
  await press('モザイク');
  await drag();
  expect(drawn()).toBe(1);
  await press('原寸で確認');
  await key({ key: 'z', ctrlKey: true });
  await drag();
  expect(drawn()).toBe(1);
  await press('編集に戻る');
  await drag();
  expect(drawn()).toBe(2);
});

it('指を離す前に原寸に切り替えたら、その線は描かない', async () => {
  await open();
  await press('モザイク');
  await drag();
  await pointer('pointerdown', 150, 100);
  await press('原寸で確認');
  await pointer('pointerup', 300, 200);
  await press('編集に戻る');
  expect(drawn()).toBe(1);
});

describe('番号と文字', () => {
  const type = (text: string) =>
    act(async () => {
      const input = document.querySelector('input');
      if (!input) throw new Error('文字の欄がない');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

  it('押した所に 1 から順に番号を置き、引いて動かせる。取り消すと動かす前に戻り、次の番号も戻る', async () => {
    await open();
    await press('番号');
    await tap(100, 100);
    await tap(200, 100);
    expect(labels()).toEqual([
      ['1', 100, 100],
      ['2', 200, 100],
    ]);
    // 中心から少しずれた所をつかんでも、ずれた分だけ飛ばない
    await pointer('pointerdown', 205, 103);
    await pointer('pointermove', 255, 153);
    expect(labels()).toEqual([['1', 100, 100]]);
    expect(document.querySelector('svg text')?.textContent).toBe('2');
    await pointer('pointerup', 305, 203);
    expect(labels()[1]).toEqual(['2', 300, 200]);
    await press('元に戻す');
    expect(labels()[1]).toEqual(['2', 200, 100]);
    await press('元に戻す');
    await tap(50, 250);
    expect(labels()[1]).toEqual(['2', 50, 250]);
  });

  it('置いた印を押しただけでは、動かしも足しもしない', async () => {
    await open();
    await press('番号');
    await tap(100, 100);
    await pointer('pointerdown', 102, 101);
    await pointer('pointermove', 103, 102);
    await pointer('pointerup', 103, 102);
    expect(labels()).toEqual([['1', 100, 100]]);
    expect(onEdit).toHaveBeenCalledOnce();
  });

  it('文字は入れてから置く。入れずに押すと欄へ移り、置いたら欄を空にする', async () => {
    await open();
    await press('文字');
    // jsdom ではダイアログの中のフォーカスを確かめられないので、移そうとしたことを見る
    const focus = vi.spyOn(HTMLInputElement.prototype, 'focus');
    await tap(200, 150);
    expect(onEdit).not.toHaveBeenCalled();
    expect(focus).toHaveBeenCalledOnce();
    await type(' 電源 ');
    await tap(200, 150);
    expect(labels()).toEqual([['電源', 200, 150]]);
    expect(document.querySelector('input')?.value).toBe('');
  });

  it('文字の欄で Ctrl+Z を押しても、画像の編集は取り消さない', async () => {
    await open();
    await press('枠');
    await drag();
    await press('文字');
    await act(async () => {
      document
        .querySelector('input')
        ?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'z', ctrlKey: true }));
    });
    expect(drawn()).toBe(1);
  });

  it('番号を置いたあとにモザイクを付けても、番号はモザイクの上に残る', async () => {
    await open();
    await press('番号');
    await tap(60, 50);
    await press('モザイク');
    await drag();
    expect(picture().shapes).toHaveLength(1);
    expect(labels()).toEqual([['1', 60, 50]]);
  });

  it('動かしている間に元に戻したら、離しても何も足さない', async () => {
    await open();
    await press('番号');
    await tap(100, 100);
    await pointer('pointerdown', 100, 100);
    await pointer('pointermove', 200, 200);
    await key({ key: 'z', ctrlKey: true });
    await pointer('pointerup', 200, 200);
    expect(labels()).toEqual([]);
    expect(onEdit).toHaveBeenLastCalledWith(null);
  });
});

it('回すと、描いたものも一緒に回り、切り抜いた範囲を新しい向きで書き出す', async () => {
  await open();
  await press('番号');
  await tap(100, 50);
  await press('切り抜き');
  await pointer('pointerdown', 20, 10);
  await pointer('pointerup', 220, 110);
  await press('右に 90 度回転');
  expect([picture().width, picture().height, picture().turns]).toEqual([300, 400, 1]);
  expect(labels()).toEqual([['1', 250, 100]]);
  exportImage.mockResolvedValue(new Blob(['edited'], { type: 'image/png' }));
  await press('変更を反映');
  expect(exportImage.mock.lastCall?.[1]).toEqual({ x: 190, y: 20, width: 100, height: 200 });
});
