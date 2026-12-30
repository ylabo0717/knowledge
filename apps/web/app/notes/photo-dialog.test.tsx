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
vi.mock('../../lib/image-canvas', () => ({ openImage, exportImage, drawEdits }));

import { WithMessages } from '../../i18n/testing';
import type { EditHistory } from '../../lib/image-edit';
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
/** いま描いてある編集の数 */
const drawn = () => drawEdits.mock.lastCall?.[2].length;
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
