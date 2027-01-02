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
import { type EditHistory, linePath, type Picture } from '../../lib/image-edit';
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
  expect(exportImage.mock.lastCall?.[1]).toEqual({ x: 190, y: 20, width: 100, height: 200 });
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
