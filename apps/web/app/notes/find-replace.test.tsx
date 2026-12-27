// @vitest-environment jsdom
import { EditorView } from 'codemirror';
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/api', () => ({ browserApi: {} }));

import { WithMessages } from '../../i18n/testing';
import { parseView } from '../../lib/testing/parsed-state';
import { useFindReplace } from './find-replace';
import { MarkdownEditor } from './markdown-editor';

/** 書く画面の本文の欄のうち、検索に関わる所だけ */
function Body({ doc, readOnly }: { doc: string; readOnly: boolean }) {
  const area = useRef<HTMLDivElement>(null);
  const find = useFindReplace(area);
  return (
    <div>
      <div data-body-bar="">{find.button}</div>
      <div ref={area}>
        <MarkdownEditor
          writer="u"
          fileMaxMib={100}
          initialDoc={doc}
          mode="live"
          readOnly={readOnly}
          extension={find.extension}
          onChange={() => {}}
          onUploadsChange={() => {}}
          ref={null}
        />
      </div>
      {find.panel}
    </div>
  );
}

let root: Root;
let container: HTMLElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  // jsdom は文字の位置を測れない
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const show = async (doc: string, readOnly = false) => {
  await act(async () =>
    root.render(
      <WithMessages>
        <Body doc={doc} readOnly={readOnly} />
      </WithMessages>,
    ),
  );
  await act(async () => parseView(editor()));
};
const content = () => document.querySelector<HTMLElement>('.cm-content') as HTMLElement;
const editor = () => EditorView.findFromDOM(content()) as EditorView;
const field = (label: string) =>
  document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
const search = () => field('検索する文字') as HTMLInputElement;
const status = () => document.querySelector('search [role="status"]')?.textContent;
const button = (name: string) => {
  const found = [...document.querySelectorAll('button')].find(
    (b) => b.getAttribute('aria-label') === name || b.textContent === name,
  );
  if (found === undefined) throw new Error(`「${name}」のボタンがない`);
  return found;
};
const press = (name: string) => act(async () => button(name).click());
const key = async (target: Element, init: KeyboardEventInit) => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event;
};
const enter = (init: KeyboardEventInit = {}) =>
  key(search(), { key: 'Enter', keyCode: 13, ...init });
const ctrlF = (target: Element) => key(target, { key: 'f', keyCode: 70, ctrlKey: true });
/** 欄の値を打った値にし、入力のイベントを送る。変換中は isComposing が true になる */
const type = (target: HTMLInputElement | null, value: string, isComposing = false) =>
  act(async () => {
    if (target === null) throw new Error('欄がない');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(target, value);
    target.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing }));
  });
const selected = () => {
  const { from, to } = editor().state.selection.main;
  return [from, to];
};
const select = (anchor: number, head: number) =>
  act(async () => {
    content().focus();
    editor().dispatch({ selection: { anchor, head } });
  });

describe('本文の検索', () => {
  it('表の中の一致箇所は、セルの中に付ける（セルを割ると、列が増えてずれる）', async () => {
    // jsdom は幅を測れず 0 にするので、列をそろえる幅にする
    const width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(800);
    await show('猫\n\n| 名前 | 数 |\n| --- | --- |\n| 黒い猫と犬 | 2 |');
    await ctrlF(content());
    await type(search(), '猫');
    const cells = [...document.querySelectorAll('.cm-table-row')].map((row) =>
      [...row.querySelectorAll('.cm-table-cell')].map((cell) => cell.textContent),
    );
    expect(cells.at(-1)).toEqual(['| 黒い猫と犬 ', '| 2 ']);
    expect(document.querySelector('.cm-table-cell .cm-searchMatch')?.textContent).toBe('猫');
    width.mockRestore();
  });

  it('本文で Ctrl+F を押すと、選んだ文字で開き、ブラウザーの検索は開かせない', async () => {
    await show('猫と犬\n猫');
    await select(0, 1);
    const event = await ctrlF(content());
    expect(event.defaultPrevented).toBe(true);
    expect(search().value).toBe('猫');
    expect(document.activeElement).toBe(search());
    expect(status()).toBe('1 / 2 件');
  });

  it('Enter で次、Shift+Enter で前の一致箇所へ移動移り、欄に打ち足せるようにカーソルを残す', async () => {
    await show('猫と犬\n猫と鳥\n猫');
    await press('検索');
    await type(search(), '猫');
    expect(status()).toBe('1 / 3 件');
    search().setSelectionRange(1, 1);
    await enter();
    expect(status()).toBe('2 / 3 件');
    expect(document.activeElement).toBe(search());
    expect(search().selectionStart).toBe(1);
    await enter({ shiftKey: true });
    await enter({ shiftKey: true });
    expect(status()).toBe('3 / 3 件');
    await press('次の一致箇所へ移動');
    expect(status()).toBe('1 / 3 件');
  });

  it('Esc で閉じて本文に戻り、一致した文字を選んでおく', async () => {
    await show('犬と猫');
    await press('検索');
    await type(search(), '猫');
    await key(search(), { key: 'Escape', keyCode: 27 });
    expect(search()).toBeNull();
    expect(document.activeElement).toBe(content());
    expect(selected()).toEqual([2, 3]);
  });

  it('開いているときに Ctrl+F を押すと、欄の文字をすべて選ぶ', async () => {
    await show('猫と犬');
    await press('検索');
    await type(search(), '猫と');
    search().setSelectionRange(1, 1);
    await ctrlF(search());
    expect([search().selectionStart, search().selectionEnd]).toEqual([0, 2]);
  });

  it('開いているとき、本文の外から開き直しても打った言葉を残し、本文からなら選んだ文字にする', async () => {
    await show('猫と犬');
    await select(0, 1);
    await ctrlF(content());
    await type(search(), '鳥');
    await press('置換欄を開く');
    field('置換後の文字')?.focus();
    await ctrlF(field('置換後の文字') as Element);
    expect(search().value).toBe('鳥');
    await press('検索');
    expect(search().value).toBe('鳥');
    await select(2, 3);
    await ctrlF(content());
    expect(search().value).toBe('犬');
  });

  it('長い 1 行を選んでいても、選んだ文字で開く', async () => {
    const line = '猫'.repeat(150);
    await show(`${line}\n犬`);
    await select(0, 150);
    await ctrlF(content());
    expect(search().value).toBe(line);
  });

  it('一致がなければ、見つからないことを知らせる', async () => {
    await show('猫と犬');
    await press('検索');
    expect(status()).toBe('');
    await type(search(), '鳥');
    expect(status()).toBe('見つかりません');
  });
});

describe('検索の欄の位置', () => {
  it('本文の上に残る行の高さが変わっても、そのすぐ下に残す', async () => {
    const resized: (() => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    await show('猫');
    const bar = document.querySelector<HTMLElement>('[data-body-bar]') as HTMLElement;
    bar.style.top = '70px';
    let height = 40;
    Object.defineProperty(bar, 'offsetHeight', { get: () => height });
    const top = () => document.querySelector<HTMLElement>('.cm-panels-top')?.style.top;
    await press('検索');
    for (const callback of resized) callback();
    expect(top()).toBe('110px');
    height = 80;
    for (const callback of resized) callback();
    expect(top()).toBe('150px');
  });
});

describe('日本語の変換', () => {
  it('変換中は検索せず、確定したら検索する', async () => {
    await show('犬と猫');
    await press('検索');
    await type(search(), 'ね', true);
    expect(search().value).toBe('ね');
    expect(status()).toBe('');
    await type(search(), '猫', true);
    await act(async () => {
      search().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    expect(search().value).toBe('猫');
    expect(status()).toBe('1 / 1 件');
  });

  it.each([
    ['変換中の Enter', { isComposing: true, keyCode: 229 }],
    ['変換を確定した Enter（Safari）', { isComposing: false, keyCode: 229 }],
  ])('%s では次へ進まない', async (_, init) => {
    await show('猫と猫');
    await press('検索');
    await type(search(), '猫');
    await enter(init);
    expect(status()).toBe('1 / 2 件');
  });

  it('変換をやめる Esc では閉じない', async () => {
    await show('猫');
    await press('検索');
    await key(search(), { key: 'Escape', keyCode: 229, isComposing: true });
    expect(search()).not.toBeNull();
  });
});

describe('置換', () => {
  /** 検索と置換の欄に入れる */
  const fill = async (from: string, to: string) => {
    await press('検索');
    await type(search(), from);
    expect(field('置換後の文字')).toBeNull();
    await press('置換欄を開く');
    await type(field('置換後の文字'), to);
  };
  const text = () => editor().state.doc.toString();

  it('「置換」でいまの一致だけを置き換え、次の一致へ進む', async () => {
    await show('猫と猫と猫');
    await fill('猫', '犬');
    await press('置換');
    expect(text()).toBe('犬と猫と猫');
    expect(status()).toBe('1 / 2 件');
    await key(field('置換後の文字') as Element, { key: 'Enter', keyCode: 13 });
    expect(text()).toBe('犬と犬と猫');
  });

  it('「置換箇所を確認」で件数を知らせ、1 回の取り消しで戻る', async () => {
    await show('猫と猫と猫');
    await fill('猫', '犬');
    await press('置換箇所を確認');
    expect(text()).toBe('猫と猫と猫');
    await press('3 件を置換');
    expect(text()).toBe('犬と犬と犬');
    expect(status()).toBe('3 件を置換しました');
    await key(content(), { key: 'z', keyCode: 90, ctrlKey: true });
    expect(text()).toBe('猫と猫と猫');
    expect(status()).toBe('1 / 3 件');
  });

  it('表記を区別し、変数と URL を外して一度に置換する', async () => {
    const doc = 'pin PIN ＰＩＮ spin pinout [pinの説明](https://example.org/pin)';
    await show(doc);
    await fill('pin', 'gpio');
    await press('置換箇所を確認');
    expect(button('7 件を置換')).toBeDefined();
    await press('表記が同じ箇所だけを選択');
    expect(button('5 件を置換')).toBeDefined();
    const choices = document.querySelectorAll<HTMLElement>('search [role="checkbox"]');
    for (const index of [3, 4, 6]) await act(async () => choices[index]?.click());
    expect(text()).toBe(doc);
    await press('2 件を置換');
    expect(text()).toBe('gpio PIN ＰＩＮ spin pinout [gpioの説明](https://example.org/pin)');
    expect(status()).toBe('2 件を置換しました');
    await key(content(), { key: 'z', keyCode: 90, ctrlKey: true });
    expect(text()).toBe(doc);
  });

  it('確認の次のページで選択を外しても、前のページの選択が残る', async () => {
    await show('pin '.repeat(21));
    await fill('pin', 'gpio');
    await press('置換箇所を確認');
    const uncheck = () =>
      act(async () => document.querySelector<HTMLElement>('search [role="checkbox"]')?.click());
    await uncheck();
    await press('次へ');
    await uncheck();
    await press('19 件を置換');
    expect(text()).toBe(`pin ${'gpio '.repeat(19)}pin `);
  });

  it('置換とキャンセルで確認ボタンに戻り、残った箇所をすぐ選び直せる', async () => {
    await show('pin PIN pin');
    await fill('pin', 'gpio');
    await press('置換箇所を確認');
    await press('表記が同じ箇所だけを選択');
    button('2 件を置換').focus();
    await press('2 件を置換');
    expect(text()).toBe('gpio PIN gpio');
    expect(document.activeElement).toBe(button('置換箇所を確認'));
    await press('置換箇所を確認');
    expect(button('1 件を置換')).toBeDefined();
    button('キャンセル').focus();
    await press('キャンセル');
    expect(document.activeElement).toBe(button('置換箇所を確認'));
    expect(text()).toBe('gpio PIN gpio');
  });

  it('確認後に本文が変わったら古い選択では置換させない', async () => {
    await show('pin');
    await fill('pin', 'gpio');
    await press('置換箇所を確認');
    await act(async () => editor().dispatch({ changes: { from: 0, insert: 's' } }));
    expect(document.querySelector('search del')).toBeNull();
    expect(text()).toBe('spin');
  });

  it('検索する文字が空なら、押しても何もしない', async () => {
    await show('猫');
    await select(0, 0);
    await fill('', '犬');
    await press('置換');
    await press('置換箇所を確認');
    expect(text()).toBe('猫');
  });

  it('読み取り専用のあいだは、検索だけができる', async () => {
    await show('猫と猫', true);
    await fill('猫', '犬');
    expect(status()).toBe('1 / 2 件');
    for (const name of ['置換', '置換箇所を確認']) {
      expect(button(name).hasAttribute('data-disabled')).toBe(true);
      await press(name);
    }
    expect(text()).toBe('猫と猫');
  });
});
