// @vitest-environment jsdom
import { IMAGE_MAX_BYTES } from '@knowledge/contract';
import { Activity, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// jsdom には canvas がないので、画像を開く・描く・書き出す所は偽物にする
const { openImage, readEditing, exportImage, drawEdits, fitsCanvas, writableTypes } = vi.hoisted(
  () => ({
    openImage: vi.fn(),
    readEditing: vi.fn(),
    exportImage: vi.fn(),
    drawEdits: vi.fn(),
    fitsCanvas: vi.fn(),
    writableTypes: vi.fn(),
  }),
);
vi.mock('../../lib/image-canvas', () => ({
  openImage,
  exportImage,
  drawEdits,
  fitsCanvas,
  writableTypes,
  loadLabelFont: async () => false,
}));

vi.mock('../../lib/api', () => ({ browserApi: { attachments: { editing: readEditing } } }));

import { WithMessages } from '../../i18n/testing';
import { linePath, type Picture } from '../../lib/image-edit';
import type { PhotoDraft } from '../../lib/image-output';
import { PhotoDialog } from './photo-dialog';

let root: Root;
let container: HTMLElement;
const onSave = vi.fn<(file: File, editing?: string) => string | null>(() => null);
const onClose = vi.fn();
const onEdit = vi.fn<(history: PhotoDraft | null) => void>();
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  fitsCanvas.mockReturnValue(true);
  // 編集して保存した画像ではない
  readEditing.mockResolvedValue({ editing: null });
  writableTypes.mockResolvedValue(['image/png', 'image/jpeg', 'image/webp']);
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
  initial: PhotoDraft | null = null,
) => {
  openImage.mockResolvedValue({ source: new Image(), type, width: 400, height: 300 });
  return show(url, initial);
};
const show = (url: string, initial: PhotoDraft | null = null) =>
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
/** 何番目に描いたかの番号を除いて比べる */
const plain = <T extends { id: number }>({ id: _, ...rest }: T) => rest;
/** 描いてある印 */
const labels = () => picture().labels.map(({ text, at }) => [text, at.x, at.y]);
/** 押して、動かさずに離す */
const tap = async (x: number, y: number) => {
  await pointer('pointerdown', x, y);
  await pointer('pointerup', x, y);
  await pointer('click', x, y);
};
/** 名前が name の欄で、一覧から選ぶ */
const choose = async (name: string, label: string | RegExp) => {
  const trigger = [...document.querySelectorAll<HTMLElement>('[role="combobox"]')].find((one) =>
    (one.getAttribute('aria-labelledby') ?? '')
      .split(' ')
      .some((id) => document.getElementById(id)?.textContent === name),
  );
  if (trigger === undefined) throw new Error(`「${name}」の欄がない`);
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    trigger.click();
  });
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    ({ textContent }) =>
      typeof label === 'string' ? textContent === label : label.test(textContent ?? ''),
  );
  if (option === undefined) throw new Error(`「${label}」が一覧にない`);
  await act(async () => option.click());
  return option;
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
    writableTypes.mockResolvedValue(['image/png', 'image/jpeg']);
    await open('/files/01/a.b.webp', 'image/webp');
    await drag();
    exportImage.mockResolvedValue(new Blob(['edited'], { type: 'image/png' }));
    await press('変更を反映');
    const [file] = onSave.mock.lastCall ?? [];
    expect([file?.name, file?.type]).toEqual(['a.b.png', 'image/png']);
  });

  it('アップロードの上限ちょうどまでは渡し、超えたらわけを出して編集を残す', async () => {
    const sized = (size: number) => new Blob([new Uint8Array(size)], { type: 'image/png' });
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

it('ぼかしを選んだら描き始める前に注意を示す', async () => {
  await open();
  await press('ぼかし');
  expect(document.body.textContent).toContain('ぼかしがかかるのは、編集した画像だけです');
});

it('原寸で確認する間は指を動かしても描き足さず、戻ってから編集できる', async () => {
  await open();
  await press('ぼかし');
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
  await press('ぼかし');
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

  it('番号を置いたあとにぼかしても、番号はぼかしの上に残る', async () => {
    await open();
    await press('番号');
    await tap(60, 50);
    await press('ぼかし');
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

describe('番号と文字の色', () => {
  const colors = () => picture().labels.map(({ text, color }) => [text, color].join());
  const shown = (name: string) => document.querySelector(`[aria-label="${name}"]`) !== null;

  it('選ぶと次に置く印から変わり、置いてある印は、動かしても回しても変わらない', async () => {
    await open();
    await press('番号');
    await tap(100, 100);
    await press('青');
    await tap(200, 100);
    await press('黄');
    await pointer('pointerdown', 100, 100);
    await pointer('pointermove', 100, 200);
    const draft = document.querySelector('canvas + svg');
    expect(draft?.querySelector('path')?.getAttribute('class')).toBe('fill-mark-red');
    await pointer('pointerup', 100, 200);
    await press('右に 90 度回転');
    expect(colors()).toEqual(['1,red', '2,blue']);
  });

  it('置いている途中から、選んだ色の地に読める色の字で見せる。線の色とも共通にする', async () => {
    await open();
    await press('枠');
    await press('黄');
    await press('番号');
    await pointer('pointerdown', 100, 100);
    const draft = document.querySelector('canvas + svg');
    expect(draft?.querySelector('path')?.getAttribute('class')).toBe('fill-mark-yellow');
    expect(draft?.querySelector('text')?.getAttribute('class')).toContain('fill-mark-black');
    await pointer('pointerup', 100, 100);
    expect(colors()).toEqual(['1,yellow']);
  });

  it('色だけを選べて、線の太さは出さない', async () => {
    await open();
    for (const tool of ['番号', '文字']) {
      await press(tool);
      expect([tool, shown('色'), shown('青'), shown('太い線')]).toEqual([tool, true, true, false]);
    }
    await press('矢印');
    expect([shown('色'), shown('青'), shown('太い線')]).toEqual([false, true, true]);
  });
});

describe('線の色と太さ', () => {
  /** 描いてある線の、形と色と太さ */
  const lines = () =>
    picture().shapes.map((shape) =>
      shape.tool === 'blur' ? shape.tool : [shape.tool, shape.line.color, shape.line.width].join(),
    );
  const pressed = (names: string[]) => names.filter((name) => button(name).ariaPressed === 'true');
  const styles = ['細い線', '普通の線', '太い線', '赤', '黄', '緑', '青', '黒', '白'];

  it('選ぶと次に描く線から変わり、描いてある線は変わらない。取り消してやり直しても、描いたときのまま', async () => {
    await open();
    await press('矢印');
    expect(pressed(styles)).toEqual(['普通の線', '赤']);
    await drag();
    await press('青');
    await press('太い線');
    expect(pressed(styles)).toEqual(['太い線', '青']);
    await drag();
    // ほかの線のツールに替えても、選んだ色と太さを引き継ぐ
    await press('枠');
    await drag();
    const drawn = ['arrow,red,medium', 'arrow,blue,thick', 'rect,blue,thick'];
    expect(lines()).toEqual(drawn);
    await press('白');
    expect(lines()).toEqual(drawn);
    for (let edits = 3; edits > 0; edits--) await press('元に戻す');
    expect(lines()).toEqual([]);
    for (let edits = 3; edits > 0; edits--) await press('やり直す');
    expect(lines()).toEqual(drawn);
  });

  it('引いている間に色やツールを替えても、その線は引き始めたときのまま描く', async () => {
    await open();
    await press('矢印');
    await pointer('pointerdown', 10, 10);
    await press('黄');
    await press('ぼかし');
    await pointer('pointerup', 110, 90);
    expect(lines()).toEqual(['arrow,red,medium']);
    await press('枠');
    await drag();
    expect(lines()).toEqual(['arrow,red,medium', 'rect,yellow,medium']);
  });

  it('引いている途中の線は、できあがりと同じ形と色で見せる', async () => {
    await open();
    await press('枠');
    await press('緑');
    await press('太い線');
    await pointer('pointerdown', 10, 10);
    await pointer('pointermove', 110, 90);
    const draft = document.querySelector('canvas + svg path');
    expect(draft?.getAttribute('class')).toBe('fill-mark-green');
    const shape = draft?.getAttribute('d');
    await pointer('pointerup', 110, 90);
    const [done] = picture().shapes;
    if (done === undefined || done.tool === 'blur') throw new Error('線を描いていない');
    expect(shape).toBe(linePath(done, picture().visible));
  });

  it('丸は、選んだ色と太さの楕円になり、縦と横がほぼ同じ長さなら引いている途中から円になる', async () => {
    await open();
    await press('丸');
    await press('青');
    await pointer('pointerdown', 10, 10);
    await pointer('pointerup', 210, 90);
    await pointer('pointerdown', 300, 200);
    await pointer('pointermove', 210, 120);
    const draft = document.querySelector('canvas + svg path')?.getAttribute('d');
    await pointer('pointerup', 210, 120);
    const line = { color: 'blue', width: 'medium' };
    expect(picture().shapes.map(plain)).toEqual([
      { tool: 'ellipse', line, area: { x: 10, y: 10, width: 200, height: 80 } },
      { tool: 'ellipse', line, area: { x: 220, y: 120, width: 80, height: 80 } },
    ]);
    const circle = picture().shapes[1];
    expect(circle?.tool === 'ellipse' && linePath(circle, picture().visible)).toBe(draft);
  });

  it('線の設定は、線を描くツールを選んだときだけ出る', async () => {
    const shown = () => document.querySelector('[aria-label="線の設定"]') !== null;
    await open();
    expect(shown()).toBe(false);
    for (const [tool, expected] of [
      ['矢印', true],
      ['番号', false],
      ['枠', true],
      ['文字', false],
      ['丸', true],
      ['ぼかし', false],
      ['切り抜き', false],
      ['矢印', true],
    ] as const) {
      await press(tool);
      expect([tool, shown()]).toEqual([tool, expected]);
    }
    await press('原寸で確認');
    expect(shown()).toBe(false);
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
  expect(exportImage.mock.lastCall?.[1]).toMatchObject({ x: 190, y: 20, width: 100, height: 200 });
});

describe('切り抜く範囲を決める', () => {
  const pull = async (from: [number, number], to: [number, number]) => {
    await pointer('pointerdown', ...from);
    await pointer('pointermove', ...to);
    await pointer('pointerup', ...to);
  };
  const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
  /** いま囲んでいる範囲 */
  const range = () => {
    const rect = document.querySelector('canvas + svg rect');
    const side = (name: string) => Number(rect?.getAttribute(name));
    return rect && box(side('x'), side('y'), side('width'), side('height'));
  };
  const disabled = (name: string) => button(name).hasAttribute('data-disabled');
  const pick = (label: string) => choose('比率', label);

  it('囲んでもまだ切り抜かず、角と中を引いて直してから「切り抜く」で決める。取り消すと元に戻る', async () => {
    await open();
    expect([disabled('切り抜く'), disabled('範囲を解除')]).toEqual([true, true]);
    await pull([40, 30], [240, 130]);
    expect([range(), picture().visible]).toMatchObject([
      box(40, 30, 200, 100),
      box(0, 0, 400, 300),
    ]);
    await pull([240, 130], [200, 120]);
    expect(range()).toEqual(box(40, 30, 160, 90));
    await pull([100, 80], [120, 90]);
    expect(range()).toEqual(box(60, 40, 160, 90));
    await press('切り抜く');
    expect([range(), picture().visible]).toMatchObject([null, box(60, 40, 160, 90)]);
    await press('元に戻す');
    expect(picture().visible).toMatchObject(box(0, 0, 400, 300));
    await press('やり直す');
    expect(picture().visible).toMatchObject(box(60, 40, 160, 90));
  });

  it('決める前に画面を離れて戻っても、囲んだ範囲は切り抜いた編集として残り、取り消せる', async () => {
    await open();
    await pull([40, 30], [240, 130]);
    const left = onEdit.mock.lastCall?.[0] ?? null;
    await press('範囲を解除');
    expect(onEdit).toHaveBeenLastCalledWith(null);
    await act(async () => root.render(null));
    await open(undefined, undefined, left);
    expect(picture().visible).toMatchObject(box(40, 30, 200, 100));
    await press('元に戻す');
    expect(picture().visible).toMatchObject(box(0, 0, 400, 300));
  });

  it('決める前なら、解除しても元に戻しても範囲だけがなくなり、前の編集とやり直しは残る', async () => {
    await open();
    await press('番号');
    await tap(100, 100);
    await press('切り抜き');
    await pull([40, 30], [240, 130]);
    await press('範囲を解除');
    expect([range(), drawn()]).toEqual([null, 1]);
    await pull([40, 30], [240, 130]);
    await press('元に戻す');
    expect([range(), drawn()]).toEqual([null, 1]);
    await press('元に戻す');
    await pull([40, 30], [240, 130]);
    await press('元に戻す');
    await press('やり直す');
    expect([range(), drawn()]).toEqual([null, 1]);
  });

  it('囲んだまま反映しても、ほかの道具に替えても、囲んだ範囲で切り抜く', async () => {
    await open();
    await pull([40, 30], [240, 130]);
    await press('矢印');
    expect(picture().visible).toMatchObject(box(40, 30, 200, 100));
    await press('元に戻す');
    await press('切り抜き');
    await pull([10, 20], [110, 90]);
    exportImage.mockResolvedValue(new Blob(['edited'], { type: 'image/png' }));
    await press('変更を反映');
    expect(exportImage.mock.lastCall?.[1]).toMatchObject(box(10, 20, 100, 70));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('囲んだまま原寸で確かめると切り抜いた結果が出て、戻ると範囲を直せる', async () => {
    await open();
    await pull([40, 30], [240, 130]);
    await press('原寸で確認');
    expect([range(), picture().visible]).toMatchObject([null, box(40, 30, 200, 100)]);
    await press('編集に戻る');
    expect([range(), picture().visible]).toMatchObject([
      box(40, 30, 200, 100),
      box(0, 0, 400, 300),
    ]);
  });

  it('比を選ぶと中に収まる範囲ができ、角を引いても比を保つ。自由に戻しても範囲は残る', async () => {
    await open();
    await pick('1:1');
    expect(range()).toEqual(box(50, 0, 300, 300));
    await pull([350, 300], [250, 120]);
    expect(range()).toEqual(box(50, 0, 200, 200));
    await pick('16:9');
    const wide = range();
    expect((wide?.width ?? 0) / (wide?.height ?? 1)).toBeCloseTo(16 / 9, 1);
    await pick('自由');
    expect(range()).toEqual(wide);
    await press('切り抜く');
    await pick('元の画像と同じ');
    const same = range();
    expect((same?.width ?? 0) / (same?.height ?? 1)).toBeCloseTo(4 / 3, 1);
  });

  it('比を数で決められる。数が足りない間は範囲を変えず、数の欄の Ctrl+Z では範囲を取り消さない', async () => {
    await open();
    await pick('数値で指定');
    expect(range()).toEqual(box(13, 0, 375, 300));
    const [width] = document.querySelectorAll<HTMLInputElement>('input[type="number"]');
    const type = (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          width,
          value,
        );
        width?.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await type('');
    expect(range()).toEqual(box(13, 0, 375, 300));
    await type('4');
    expect(range()?.width).toBe(range()?.height);
    await act(async () => {
      width?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }),
      );
    });
    expect(range()).not.toBeNull();
  });

  it('全体を囲んだ範囲も解除でき、中を引くと囲み直せる', async () => {
    await open();
    await pick('元の画像と同じ');
    expect([range(), disabled('範囲を解除')]).toEqual([box(0, 0, 400, 300), false]);
    await pick('自由');
    await pull([40, 30], [240, 130]);
    expect(range()).toEqual(box(40, 30, 200, 100));
    await pick('元の画像と同じ');
    await press('元に戻す');
    expect([range(), disabled('元に戻す')]).toEqual([null, true]);
  });

  it('囲んでいる間は、やり直しで範囲を失わない', async () => {
    await open();
    await press('番号');
    await tap(100, 100);
    await press('元に戻す');
    await press('切り抜き');
    await pull([40, 30], [240, 130]);
    expect(disabled('やり直す')).toBe(true);
    await key({ key: 'y', ctrlKey: true });
    expect([range(), drawn()]).toEqual([box(40, 30, 200, 100), 0]);
    await press('範囲を解除');
    await key({ key: 'y', ctrlKey: true });
    expect(drawn()).toBe(1);
  });

  it('比を選び直しても、手で囲んだ範囲から合わせるので、だんだん小さくならない', async () => {
    await open();
    await pull([40, 30], [240, 130]);
    await pick('1:1');
    const square = range();
    for (const ratio of ['9:16', '16:9', '1:1']) await pick(ratio);
    expect(range()).toEqual(square);
    // 範囲の中を押して離しただけでは、手で囲んだ範囲は替わらない
    await pick('9:16');
    await tap(140, 80);
    await pick('1:1');
    expect(range()).toEqual(square);
  });

  it('比に合わせた範囲の角や中を押して指が少し震えただけでは、手で囲んだ範囲も見えている範囲も変わらない', async () => {
    await open();
    await pull([40, 30], [240, 120]);
    await pick('1:1');
    const square = range();
    await pick('16:9');
    const wide = range();
    if (wide === null) throw new Error('範囲がない');
    const [right, bottom] = [wide.x + wide.width, wide.y + wide.height];
    await tap(right, bottom);
    await pull([right, bottom], [right + 1, bottom + 2]);
    await pull([right - 40, bottom - 40], [right - 41, bottom - 38]);
    expect(range()).toEqual(wide);
    await pick('1:1');
    expect(range()).toEqual(square);
  });

  it('端から寄せた範囲を動かしたあと、比を選び直して戻しても、動かした所に残る', async () => {
    await open();
    await pull([380, 20], [400, 280]);
    await pick('1:1');
    const start = range();
    if (start === null) throw new Error('範囲がない');
    await pull([start.x + 30, start.y + 30], [start.x - 20, start.y + 30]);
    expect(range()).toEqual({ ...start, x: start.x - 50 });
    await pick('16:9');
    await pick('1:1');
    expect(range()).toEqual({ ...start, x: start.x - 50 });
  });

  it('動かせない端へ引いても、手で囲んだ所から合わせ直せる', async () => {
    await open();
    await pull([380, 20], [400, 280]);
    await pick('9:16');
    const tall = range();
    await pick('1:1');
    const start = range();
    if (start === null) throw new Error('範囲がない');
    await pull([start.x + 30, start.y + 30], [start.x + 60, start.y + 30]);
    expect(range()).toEqual(start);
    await pick('9:16');
    expect(range()).toEqual(tall);
  });

  it('前と同じ大きさに囲み直しても、比は囲み直した範囲から合わせる', async () => {
    await open();
    await pull([0, 0], [400, 290]);
    await pick('1:1');
    const before = range();
    await pull([0, 0], [300, 300]);
    expect(range()).toMatchObject({ width: before?.width, height: before?.height });
    await pick('4:3');
    const redrawn = range();
    expect((redrawn?.width ?? 0) * (redrawn?.height ?? 0)).toBeCloseTo(300 * 300, -3);
  });

  it('引いている途中で元に戻したら、離しても範囲は戻らない', async () => {
    await open();
    await pull([40, 30], [240, 130]);
    await pointer('pointerdown', 100, 80);
    await pointer('pointermove', 120, 90);
    await key({ key: 'z', ctrlKey: true });
    await pointer('pointerup', 120, 90);
    expect(range()).toBeNull();
  });

  it('引いている途中でほかの道具に替えたら、離しても範囲は戻らない', async () => {
    await open();
    await pointer('pointerdown', 40, 30);
    await pointer('pointermove', 240, 130);
    await press('矢印');
    await pointer('pointerup', 240, 130);
    await press('切り抜き');
    expect([range(), drawn()]).toEqual([null, 0]);
  });

  it('左右反転しても、置いた番号は消えずに一緒に移る。囲んだ範囲は切り抜いてから反転する', async () => {
    await open();
    await press('番号');
    await tap(100, 100);
    await press('切り抜き');
    await pull([40, 30], [240, 230]);
    await press('左右反転');
    expect(picture()).toMatchObject({ mirrored: true, turns: 0, visible: box(160, 30, 200, 200) });
    expect(labels()).toEqual([['1', 300, 100]]);
    await press('元に戻す');
    expect([labels(), picture().visible]).toMatchObject([[['1', 100, 100]], box(40, 30, 200, 200)]);
  });
});

describe('描いてあるものを選んで直す', () => {
  const handles = () =>
    [...document.querySelectorAll<HTMLElement>('[data-handle]')].map((handle) =>
      [handle.dataset.handle, handle.style.left, handle.style.top].join(' '),
    );
  const pull = async (from: [number, number], to: [number, number]) => {
    await pointer('pointerdown', ...from);
    await pointer('pointermove', ...to);
    await pointer('pointerup', ...to);
  };
  const arrow = () => {
    const [shape] = picture().shapes;
    if (shape?.tool !== 'arrow') throw new Error('矢印がない');
    return shape;
  };
  const drawArrow = async () => {
    await open();
    await press('矢印');
    await pull([100, 200], [300, 200]);
  };

  it('描いた矢印は「選択」に替えるとすぐ直せ、真ん中を引くと両端を保って曲がり、戻すとまっすぐになる', async () => {
    await drawArrow();
    expect(handles()).toEqual([]);
    await press('選択');
    expect(handles()).toHaveLength(3);
    await pull([200, 200], [200, 100]);
    const bent = { from: { x: 100, y: 200 }, to: { x: 300, y: 200 }, bend: { x: 200, y: 100 } };
    expect(arrow()).toMatchObject(bent);
    await pull([300, 200], [350, 250]);
    expect(arrow()).toMatchObject({ ...bent, to: { x: 350, y: 250 } });
    await press('元に戻す');
    expect(arrow()).toMatchObject(bent);
    await pull([200, 100], [204, 197]);
    expect(arrow().bend).toBeNull();
    await press('元に戻す');
    await press('やり直す');
    expect(arrow().bend).toBeNull();
  });

  it('選んだものだけの色と太さを変える。次に描くものの色は変わらず、取り消せる', async () => {
    await drawArrow();
    await press('枠');
    await pull([20, 20], [80, 80]);
    await press('選択');
    // 矢印を選び直す
    await tap(150, 200);
    await press('青');
    await press('太い線');
    const lines = () =>
      picture().shapes.map((shape) => (shape.tool === 'blur' ? null : shape.line));
    const red = { color: 'red', width: 'medium' };
    expect(lines()).toEqual([{ color: 'blue', width: 'thick' }, red]);
    expect(button('青').ariaPressed).toBe('true');
    const edits = onEdit.mock.calls.length;
    await press('青');
    expect(onEdit).toHaveBeenCalledTimes(edits);
    await press('元に戻す');
    expect(lines()).toEqual([{ color: 'blue', width: 'medium' }, red]);
    await press('枠');
    expect(button('赤').ariaPressed).toBe('true');
  });

  it('何も選んでいなければ色も太さも押せず、番号を選ぶと色だけを押せる', async () => {
    await open();
    await press('番号');
    await tap(100, 100);
    await press('選択');
    const usable = (name: string) => !button(name).hasAttribute('data-disabled');
    expect([usable('青'), usable('太い線')]).toEqual([true, false]);
    await press('青');
    expect(picture().labels[0]?.color).toBe('blue');
    await tap(300, 250);
    expect([usable('青'), usable('太い線')]).toEqual([false, false]);
    expect(onEdit).toHaveBeenCalledTimes(2);
  });

  it('ぼかしの強さは、次のぼかしから変わり、入れたぼかしは「選択」で選んで変えられる。引いても動かない', async () => {
    const blurs = () =>
      picture().shapes.flatMap((shape) => (shape.tool === 'blur' ? [shape.strength] : []));
    const colored = () => [...document.querySelectorAll('button')].some((b) => b.title === '青');
    await open();
    await press('ぼかし');
    expect([button('標準のぼかし').ariaPressed, colored()]).toEqual(['true', false]);
    await pull([50, 50], [150, 120]);
    await press('最も強いぼかし');
    await pull([200, 50], [300, 120]);
    expect(blurs()).toEqual(['normal', 'strongest']);
    await press('選択');
    expect(button('最も強いぼかし').ariaPressed).toBe('true');
    const areas = () => picture().shapes.map((shape) => 'area' in shape && shape.area);
    const before = areas();
    await pull([100, 85], [180, 200]);
    expect(areas()).toEqual(before);
    await press('強いぼかし');
    expect(blurs()).toEqual(['strong', 'strongest']);
    await press('元に戻す');
    expect(blurs()).toEqual(['normal', 'strongest']);
    // 何も選んでいなければ、太さと色を出す
    await tap(380, 280);
    expect(button('太い線').hasAttribute('data-disabled')).toBe(true);
  });

  it('枠を選んで動かすと、ほかのものは変わらず、選んだままになる', async () => {
    await drawArrow();
    await press('枠');
    await pull([20, 20], [80, 80]);
    await press('選択');
    await pull([50, 50], [150, 60]);
    expect(picture().shapes.map(plain)[1]).toMatchObject({
      area: { x: 120, y: 30, width: 60, height: 60 },
    });
    expect(arrow()).toMatchObject({ from: { x: 100, y: 200 }, bend: null });
    expect(handles()).toHaveLength(4);
    await press('元に戻す');
    await press('元に戻す');
    // 枠を描いたことまで取り消したら、選んでいるものはない
    expect(handles()).toEqual([]);
  });

  it('引いている間は、できあがりと同じ形で見せ、元の所には描かない。やめると元に戻る', async () => {
    await drawArrow();
    await press('選択');
    await pointer('pointerdown', 200, 200);
    await pointer('pointermove', 200, 100);
    expect(picture().shapes).toEqual([]);
    const draft = document.querySelector('canvas + svg path')?.getAttribute('d');
    await pointer('pointercancel', 200, 100);
    expect(arrow().bend).toBeNull();
    await pull([200, 200], [200, 100]);
    expect(linePath(arrow(), picture().visible)).toBe(draft);
  });

  it('端に押し当てたか、引いて戻しただけなら、取り消しの 1 回に数えず、やり直しも残す', async () => {
    await open();
    await press('番号');
    await tap(0, 100);
    await press('枠');
    await pull([100, 20], [200, 80]);
    await tap(300, 200);
    await press('元に戻す');
    await press('選択');
    const edits = onEdit.mock.calls.length;
    await pull([10, 100], [0, 100]);
    await pointer('pointerdown', 10, 100);
    await pointer('pointermove', 60, 100);
    await pointer('pointermove', 10, 100);
    await pointer('pointerup', 10, 100);
    expect(onEdit).toHaveBeenCalledTimes(edits);
    await press('やり直す');
    expect(drawn()).toBe(2);
  });

  it('引いている途中で反映しても、つかんでいるものが抜けない', async () => {
    await drawArrow();
    await press('選択');
    await pointer('pointerdown', 200, 200);
    await pointer('pointermove', 200, 100);
    expect(drawn()).toBe(0);
    let exported = 0;
    exportImage.mockImplementation(async () => {
      exported = drawn();
      return new Blob(['edited'], { type: 'image/png' });
    });
    await press('変更を反映');
    expect(exported).toBe(1);
  });

  it('原寸で確認する間と、ほかのツールでは、つかむ所を出さない', async () => {
    await drawArrow();
    await press('選択');
    await press('原寸で確認');
    expect(handles()).toEqual([]);
    await press('編集に戻る');
    expect(handles()).toHaveLength(3);
    await press('ぼかし');
    expect(handles()).toEqual([]);
  });
});

describe('吹き出し・ペン・余白', () => {
  const field = () => {
    const input = document.querySelector<HTMLInputElement>('input[aria-label="画像に入れる文字"]');
    if (input === null) throw new Error('文字の欄がない');
    return input;
  };
  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        field(),
        value,
      );
      field().dispatchEvent(new Event('input', { bubbles: true }));
    });
  const leave = () =>
    act(async () => void field().dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
  const pull = async (from: [number, number], ...to: [number, number][]) => {
    await pointer('pointerdown', ...from);
    for (const at of to) await pointer('pointermove', ...at);
    await pointer('pointerup', ...(to.at(-1) ?? from));
  };
  const callout = () => {
    const [label] = picture().labels;
    if (label?.tool !== 'callout') throw new Error('吹き出しがない');
    return label;
  };
  const put = async (text = 'ここを押す') => {
    await open();
    await press('吹き出し');
    await type(text);
    await tap(200, 50);
  };

  it('吹き出しは、押した所を指して離れた所に出る。先と文字を別々に動かせ、取り消せる', async () => {
    await put();
    expect(callout().tip).toEqual({ x: 200, y: 50 });
    const { at } = callout();
    expect(Math.abs(at.y - 50)).toBeGreaterThan(20);
    expect(field().value).toBe('');
    await press('選択');
    await pull([200, 50], [120, 60]);
    expect(callout()).toMatchObject({ at, tip: { x: 120, y: 60 } });
    await pull([at.x, at.y], [at.x + 30, at.y + 90]);
    expect(callout()).toMatchObject({
      at: { x: at.x + 30, y: at.y + 90 },
      tip: { x: 120, y: 60 },
    });
    await press('元に戻す');
    await press('元に戻す');
    expect(callout()).toMatchObject({ at, tip: { x: 200, y: 50 } });
  });

  it('文字を置いたあとは欄へ移らず、空のまま押したときだけ移る', async () => {
    await open();
    await press('吹き出し');
    const focus = vi.spyOn(field(), 'focus');
    await type('ここ');
    await tap(200, 50);
    expect([picture().labels.length, focus.mock.calls.length]).toEqual([1, 0]);
    await tap(20, 250);
    expect([picture().labels.length, focus.mock.calls.length]).toEqual([1, 1]);
  });

  it('置いた文字をあとから書き直せる。続けて打った分は 1 回で戻る', async () => {
    await put();
    await press('選択');
    expect(field().value).toBe('ここを押す');
    await type('ここ');
    await type('ここを長押し');
    expect(callout().text).toBe('ここを長押し');
    await press('元に戻す');
    expect([callout().text, field().value]).toEqual(['ここを押す', 'ここを押す']);
  });

  it('字をすべて消しても、印は消す前のまま残る。欄を離れると元の字に戻る', async () => {
    await put();
    await press('選択');
    await type('');
    expect([field().value, callout().text]).toEqual(['', 'ここを押す']);
    await leave();
    expect(field().value).toBe('ここを押す');
    await type('');
    await type('別の文');
    expect([field().value, callout().text]).toEqual(['別の文', '別の文']);
  });

  it('番号を選んだときと何も選んでいないときは、文字の欄を使えない', async () => {
    await open();
    await press('番号');
    await tap(100, 100);
    await press('選択');
    expect(field().disabled).toBe(true);
    await tap(300, 250);
    expect(field().disabled).toBe(true);
  });

  it('文字に切り替えたら、吹き出しに打った長い文も、文字の長さまでで置く', async () => {
    await open();
    await press('吹き出し');
    await type('あ'.repeat(40));
    await press('文字');
    await tap(200, 150);
    expect(picture().labels[0]?.text).toBe('あ'.repeat(20));
  });

  it('ペンは、引いた点を通る線になる。近すぎる点は省き、押しただけでは何も描かない', async () => {
    await open();
    await press('ペン');
    await press('青');
    await tap(50, 50);
    expect(onEdit).not.toHaveBeenCalled();
    await pull([100, 100], [101, 101], [150, 120], [200, 90]);
    expect(picture().shapes.map(plain)).toEqual([
      {
        tool: 'pen',
        line: { color: 'blue', width: 'medium' },
        points: [
          { x: 100, y: 100 },
          { x: 150, y: 120 },
          { x: 200, y: 90 },
        ],
      },
    ]);
  });

  it('余白を足すと、その側に 4 分の 1 だけ広がり、描いたものは画像に付いたまま残る。取り消せる', async () => {
    await open();
    await press('番号');
    await tap(100, 100);
    await press('余白');
    await press('左に足す');
    expect(picture().visible).toMatchObject({ x: 0, y: 0, width: 500, height: 300 });
    expect(labels()).toEqual([['1', 200, 100]]);
    await press('下に足す');
    expect(picture().visible).toMatchObject({ x: 0, y: 0, width: 500, height: 375 });
    await press('元に戻す');
    await press('元に戻す');
    expect([picture().visible.width, labels()]).toEqual([400, [['1', 100, 100]]]);
  });

  it('ブラウザーが描けない大きさになるなら、余白を足さずにわけを出す', async () => {
    await open();
    await press('余白');
    fitsCanvas.mockReturnValue(false);
    await press('右に足す');
    expect(onEdit).not.toHaveBeenCalled();
    expect(alertText()).toContain('500');
  });
});

describe('サイズと形式', () => {
  const text = () => document.body.textContent ?? '';
  const disabled = (name: string) => button(name).hasAttribute('data-disabled');
  /** 頼まれた大きさと形式の画像を作る。容量は画素の数にする */
  const make = () =>
    exportImage.mockImplementation(
      async (_canvas, _area, { width, height }, type: string) =>
        new Blob([new Uint8Array(width * height)], { type }),
    );
  const write = vi.fn<(items: unknown[]) => Promise<void>>();
  beforeEach(() => {
    make();
    write.mockResolvedValue();
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write } });
    vi.stubGlobal(
      'ClipboardItem',
      class {
        static supports = (type: string) => type === 'image/png';
        constructor(readonly items: Record<string, Blob>) {}
      },
    );
  });
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('縮尺と形式を選ぶと、書き出す前に縦横と容量の目安が出て、そのとおりに本文へ入る', async () => {
    await open();
    expect(text()).toContain('400 × 300 px・PNG');
    await press('サイズと形式');
    expect(text()).toContain('約 117.2 KB');
    await choose('大きさ', '50%');
    expect(text()).toContain('200 × 150 px ・ 約 29.3 KB');
    await choose('形式', 'JPEG');
    expect(text()).toContain('透明な部分は白くなります');
    // 何も描いていなくても、縮めた画像に替えられる
    await press('変更を反映');
    const [file] = onSave.mock.lastCall ?? [];
    expect([file?.name, file?.type, file?.size]).toEqual(['画面.jpg', 'image/jpeg', 30_000]);
  });

  it('大きすぎて反映できなかったあと、選び直すと断りの文が消えて反映できる', async () => {
    await open();
    exportImage.mockResolvedValueOnce(
      new Blob([new Uint8Array(IMAGE_MAX_BYTES + 1)], { type: 'image/png' }),
    );
    await press('枠');
    await drag();
    await press('変更を反映');
    expect(alertText()).toContain('編集した画像のサイズが大きすぎます');
    await press('サイズと形式');
    await choose('大きさ', '50%');
    expect(alertText()).toBeUndefined();
    await press('変更を反映');
    expect(onSave).toHaveBeenCalledOnce();
  });

  it('囲んだ範囲は切り抜いてから、縦横を出す', async () => {
    await open();
    await pointer('pointerdown', 0, 0);
    await pointer('pointermove', 200, 100);
    await pointer('pointerup', 200, 100);
    await press('サイズと形式');
    expect(text()).toContain('200 × 100 px・PNG');
    expect(exportImage.mock.lastCall?.[1]).toMatchObject({ x: 0, y: 0, width: 200, height: 100 });
  });

  it('このブラウザーで書き出せない形式は、そう書いて選べないようにする', async () => {
    await open();
    await press('サイズと形式');
    const option = await choose('形式', /^AVIF/);
    expect(option.textContent).toBe('AVIF（このブラウザーでは使えません）');
    expect(text()).toContain('400 × 300 px・PNG');
  });

  it('書き出せても、ノートに入れられない形式では反映できず、ファイルには保存できる', async () => {
    writableTypes.mockResolvedValue(['image/png', 'image/avif']);
    await open();
    await drag();
    await press('サイズと形式');
    await choose('形式', 'AVIF');
    expect(text()).toContain('ノートには入れられません。');
    expect([disabled('変更を反映'), disabled('画像をコピー'), disabled('ファイルに保存')]).toEqual([
      true,
      true,
      false,
    ]);
  });

  it('見せている容量の画像を、そのままコピーし、ファイルにも保存する。本文は変えない', async () => {
    await open();
    await drag();
    await press('サイズと形式');
    await press('画像をコピー');
    const [[item]] = write.mock.lastCall as [[{ items: Record<string, Blob> }]];
    expect(item.items['image/png']?.size).toBe(8_000);
    expect(text()).toContain('コピーしました');
    write.mockRejectedValue(new Error('断られた'));
    await press('画像をコピー');
    expect(text()).toContain('コピーできませんでした');

    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push(`${this.download} ${this.href}`);
    });
    URL.createObjectURL = () => 'blob:made';
    await press('ファイルに保存');
    expect(saved).toEqual(['画面.png blob:made']);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('続けて選んだら、先に頼んだ容量があとから届いても、いまの設定の容量を出す', async () => {
    await open();
    const finish = new Map<number, (blob: Blob) => void>();
    exportImage.mockImplementation(
      (_canvas, _area, { width }) => new Promise((resolve) => finish.set(width, resolve)),
    );
    const done = (width: number, bytes: number) =>
      act(async () => finish.get(width)?.(new Blob([new Uint8Array(bytes)])));
    await press('サイズと形式');
    await choose('大きさ', '50%');
    expect(text()).toContain('容量を計算中…');
    expect(disabled('ファイルに保存')).toBe(true);
    await done(200, 100);
    await done(400, 900);
    expect(text()).toContain('約 100 B');
  });

  it('開いたまま編集を取り消すと、見せる縦横も、コピーする画像も、いまの編集のものになる', async () => {
    await open();
    await pointer('pointerdown', 0, 0);
    await pointer('pointermove', 200, 100);
    await pointer('pointerup', 200, 100);
    await press('サイズと形式');
    await key({ key: 'z', ctrlKey: true });
    expect(text()).toContain('400 × 300 px ・ 約 117.2 KB');
    await press('画像をコピー');
    const [[item]] = write.mock.lastCall as [[{ items: Record<string, Blob> }]];
    expect(item.items['image/png']?.size).toBe(120_000);
  });

  it('選んだ大きさと形式は、画面を離れて戻っても残り、閉じる前には捨ててよいか確かめる', async () => {
    await open();
    await press('サイズと形式');
    await choose('大きさ', '50%');
    await choose('形式', 'JPEG');
    const draft = onEdit.mock.lastCall?.[0] ?? null;
    expect(draft).toMatchObject({ edits: [], output: { scale: '50', type: 'image/jpeg' } });
    await act(async () => root.unmount());
    root = createRoot(container);
    await open(undefined, undefined, draft);
    expect(text()).toContain('200 × 150 px・JPEG');
    await press('キャンセル');
    expect(onClose).not.toHaveBeenCalled();
    expect(text()).toContain('編集した内容を破棄しますか？');
  });

  it('元の大きさと形式に選び直したら、変えていないことになる', async () => {
    await open();
    await press('サイズと形式');
    await choose('大きさ', '50%');
    await choose('大きさ', '100%');
    expect([onEdit.mock.lastCall?.[0], disabled('変更を反映')]).toEqual([null, true]);
  });

  it('書き出せる形式が分かるまでは、編集を残して戻ったときも反映できない。分かれば元の形式で渡す', async () => {
    let found: (types: string[]) => void = () => {};
    writableTypes.mockReturnValue(
      new Promise((resolve) => {
        found = resolve;
      }),
    );
    const edits = [{ tool: 'rotate' } as const];
    await open('/files/01/a.jpg', 'image/jpeg', {
      edits,
      undone: [],
      output: { scale: '100', type: 'image/jpeg' },
      sourceId: '01',
    });
    expect(disabled('変更を反映')).toBe(true);
    await act(async () => found(['image/png', 'image/jpeg']));
    await press('変更を反映');
    expect(onSave.mock.lastCall?.[0].type).toBe('image/jpeg');
  });

  it.each([
    ['v1.2', 'v1.2.png'],
    ['a.JPG', 'a.png'],
    ['a.png', 'a.png'],
  ])('名前の途中の「.」は残し、画像の拡張子だけを替える（%s → %s）', async (name, expected) => {
    await open(`/files/01/${name}`);
    await press('右に 90 度回転');
    await press('変更を反映');
    expect(onSave.mock.lastCall?.[0].name).toBe(expected);
  });

  it('画像を作れなければ、そう出して、コピーも保存もさせない', async () => {
    exportImage.mockResolvedValue(null);
    await open();
    await press('サイズと形式');
    expect(text()).toContain('画像を作成できませんでした');
    expect([disabled('画像をコピー'), disabled('ファイルに保存')]).toEqual([true, true]);
  });
});

describe('編集して保存した画像を開き直す', () => {
  const number = { tool: 'number' as const, color: 'red' as const, at: { x: 100, y: 80 } };
  const reopen = (initial: PhotoDraft | null = null) => {
    readEditing.mockResolvedValue({
      editing: {
        edits: [number],
        scale: '50',
        type: 'image/webp',
        sourceUrl: '/files/original/a.png',
      },
    });
    exportImage.mockImplementation(
      async (_canvas, _area, _size, type) => new Blob(['x'], { type }),
    );
    return open('/files/edited/a.webp', 'image/png', initial);
  };
  const sent = () => JSON.parse(onSave.mock.lastCall?.[1] ?? 'null');

  it('もとの画像に注釈を載せて開き、1 つずつ直して、もとの画像と編集を添えて保存する', async () => {
    await reopen();
    expect(openImage.mock.lastCall?.[0]).toBe('/files/original/a.png');
    expect(labels()).toEqual([['1', 100, 80]]);
    // 開いただけでは変わっていないので、反映するものも、閉じるときに失うものもない
    expect(button('変更を反映').ariaDisabled).toBe('true');
    await tap(100, 80);
    await press('青');
    await press('変更を反映');
    expect(exportImage.mock.lastCall?.slice(2)).toEqual([
      { width: 200, height: 150 },
      'image/webp',
    ]);
    expect(sent()).toEqual({
      sourceId: 'original',
      edits: [number, { tool: 'style', id: 0, style: { color: 'blue' } }],
      scale: '50',
      type: 'image/webp',
    });
  });

  it('前に描いたものも取り消せる。やり直して保存したときと同じに戻れば、変更なしに戻る', async () => {
    await reopen();
    await press('元に戻す');
    expect(labels()).toEqual([]);
    expect(onEdit.mock.lastCall?.[0]?.edits).toEqual([]);
    expect(button('変更を反映').ariaDisabled).toBeNull();
    await press('やり直す');
    expect(onEdit.mock.lastCall?.[0]).toBeNull();
    expect(button('変更を反映').ariaDisabled).toBe('true');
  });

  it('確定していない編集が残っていれば、保存した編集より優先する', async () => {
    await reopen({
      edits: [number, { ...number, at: { x: 200, y: 80 } }],
      undone: [],
      output: { scale: '50', type: 'image/webp' },
      sourceId: 'original',
    });
    expect(labels()).toHaveLength(2);
    expect(button('変更を反映').ariaDisabled).toBeNull();
  });

  it('編集を読めずに見えているとおりの画像へ加えた編集は、戻って編集を読めても、もとの画像には重ねない', async () => {
    readEditing.mockRejectedValueOnce(new Error('届かない'));
    await open('/files/edited/a.png');
    await drag();
    const draft = onEdit.mock.lastCall?.[0] ?? null;
    expect(draft?.sourceId).toBe('edited');
    await act(async () => root.render(null));
    openImage.mockClear();
    await reopen(draft);
    expect(openImage.mock.calls.map(([url]) => url)).toEqual(['/files/edited/a.webp']);
    await press('変更を反映');
    expect(sent()).toMatchObject({ sourceId: 'edited', edits: draft?.edits });
  });

  it('画面が隠れて戻ったときも、編集は重ねていた画像に重ねたままにする', async () => {
    readEditing.mockRejectedValueOnce(new Error('届かない'));
    openImage.mockResolvedValue({
      source: new Image(),
      type: 'image/png',
      width: 400,
      height: 300,
    });
    const render = (mode: 'visible' | 'hidden') =>
      act(async () =>
        root.render(
          <WithMessages>
            <Activity mode={mode}>
              <PhotoDialog
                url="/files/edited/a.png"
                initial={null}
                onEdit={onEdit}
                onSave={onSave}
                onClose={onClose}
                finalFocus={() => null}
              />
            </Activity>
          </WithMessages>,
        ),
      );
    await render('visible');
    await drag();
    readEditing.mockResolvedValue({
      editing: {
        edits: [number],
        scale: '50',
        type: 'image/png',
        sourceUrl: '/files/original/a.png',
      },
    });
    await render('hidden');
    openImage.mockClear();
    await render('visible');
    expect(openImage.mock.calls.map(([url]) => url)).toEqual(['/files/edited/a.png']);
  });

  it('保存した形式をこのブラウザーで書き出せなければ、PNG にする。開いただけでは変更にしない', async () => {
    writableTypes.mockResolvedValueOnce(['image/png', 'image/jpeg']);
    await reopen();
    expect(button('変更を反映').ariaDisabled).toBe('true');
    await press('元に戻す');
    await press('変更を反映');
    expect(exportImage.mock.lastCall?.[3]).toBe('image/png');
    expect(sent()).toMatchObject({ type: 'image/png', scale: '50' });
  });

  it('はじめて編集した画像は、その画像をもとにして添える', async () => {
    exportImage.mockResolvedValue(new Blob(['x'], { type: 'image/png' }));
    await open('/files/first/a.png');
    await drag();
    await press('変更を反映');
    expect(sent()).toMatchObject({ sourceId: 'first', edits: [{ tool: 'crop' }], scale: '100' });
  });
});
