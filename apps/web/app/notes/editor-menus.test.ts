// @vitest-environment jsdom

import { history, undo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';
import { wordsIn } from '../../i18n/testing';
import { livePreview } from '../../lib/live-preview';
import {
  failImageUpload,
  finishImageUpload,
  pendingImages,
  startImageReplacement,
  startImageUploads,
} from '../../lib/pending-images';
import { parseView } from '../../lib/testing/parsed-state';
import { editTableButtons, imageTools, toggleEmbedButtons } from './editor-menus';

const t = wordsIn('BodyEditor');

it('本文の解析が後から終わったときも、図の後ろに「図を編集」を付ける', () => {
  const language = new Compartment();
  const view = new EditorView({
    doc: '![図](/files/01/a.svg)',
    extensions: [language.of([]), imageTools({ diagram: () => {}, photo: () => {} }, () => '', t)],
  });
  expect(view.dom.querySelector('.cm-edit-diagram')).toBeNull();
  // 本文も見える範囲も変えずに、構文木だけを替える
  view.dispatch({ effects: language.reconfigure(markdown()) });
  parseView(view);
  expect(view.dom.querySelector('.cm-edit-diagram')).not.toBeNull();
  view.destroy();
});

it('打った直後に本文の解析が間に合わない間、表とファイルの行のボタンは、読めた所にだけ出す', () => {
  const language = new Compartment();
  const view = new EditorView({
    doc: '前\n\n| a |\n| --- |\n| 1 |\n\n![資料](/files/0190c3a2-1111-7000-8000-00000000000a/a.pdf)\n',
    extensions: [
      language.of(markdown({ base: markdownLanguage })),
      editTableButtons(() => {}, t),
      toggleEmbedButtons(t),
    ],
  });
  const buttons = () => view.dom.querySelectorAll('.cm-edit-table, .cm-toggle-embed').length;
  parseView(view);
  expect(buttons()).toBe(2);
  view.dispatch({ changes: { from: 0, insert: '手順' }, effects: language.reconfigure([]) });
  expect(buttons()).toBe(0);
  view.destroy();
});

describe('画像の後ろの「画像を編集」', () => {
  const photo = '![画面](/files/01/a.png)';
  const create = (doc: string) => {
    const edited = vi.fn();
    const view = new EditorView({
      doc,
      extensions: [
        markdown(),
        pendingImages(() => '', t),
        imageTools({ diagram: () => {}, photo: edited }, () => 'a.png', t),
      ],
    });
    parseView(view);
    const buttons = () => [...view.dom.querySelectorAll<HTMLElement>('.cm-edit-photo')];
    return { view, edited, buttons };
  };

  it('図には「図を編集」、画像には「画像を編集」を付け、GIF と外の画像には付けない', () => {
    const { view } = create(
      `${photo}\n![図](/files/02/b.svg)\n![動く絵](/files/03/c.gif)\n![外](https://example.com/d.png)`,
    );
    expect([...view.dom.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      '画像を編集',
      '図を編集',
    ]);
  });

  const thumbnails = (view: EditorView) => [
    ...view.dom.querySelectorAll<HTMLImageElement>('.cm-thumbnail img'),
  ];
  const shown = (view: EditorView) =>
    thumbnails(view)
      .filter((image) => !image.closest('[hidden]'))
      .map((image) => image.getAttribute('src'));

  it('画像と図の後ろに小さな写真を出し、GIF・外の画像・画像でない添付には出さない。本文の文字は変えない', () => {
    const doc = `${photo}\n![図](/files/02/b.svg)\n![動く絵](/files/03/c.gif)\n![外](https://example.com/d.png)\n[資料](/files/04/e.pdf)\n![資料](/files/04/e.pdf)`;
    const { view } = create(doc);
    expect(shown(view)).toEqual(['/files/01/a.png', '/files/02/b.svg']);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('打っても、URL の名前を直しても、同じ写真は読み込み直さない。別のファイルにすると、その写真に替わる', () => {
    const { view } = create(`${photo}\n`);
    const [before] = thumbnails(view);
    view.dispatch({ changes: { from: 0, insert: '手順 1 ' } });
    view.dispatch({ changes: { from: view.state.doc.length, insert: '説明' } });
    parseView(view);
    expect(thumbnails(view)).toEqual([before]);
    const at = view.state.doc.toString().indexOf('a.png');
    view.dispatch({ changes: { from: at, to: at + 1, insert: 'b' } });
    parseView(view);
    expect(thumbnails(view)).toEqual([before]);
    view.dispatch({ changes: { from: at - 3, to: at - 1, insert: '02' } });
    parseView(view);
    expect(shown(view)).toEqual(['/files/02/b.png']);
  });

  it('打った直後に本文の解析が間に合わなくても、出ている写真とボタンを消さない', () => {
    const language = new Compartment();
    const view = new EditorView({
      doc: `${photo}\n`,
      extensions: [
        language.of(markdown()),
        imageTools({ diagram: () => {}, photo: () => {} }, () => '', t),
      ],
    });
    parseView(view);
    const before = thumbnails(view);
    expect(before).toHaveLength(1);
    // 構文木が読めない間の入力。長い本文で、決めた時間までに解析が終わらないときと同じ
    view.dispatch({ changes: { from: 0, insert: '手順 1 ' }, effects: language.reconfigure([]) });
    expect(thumbnails(view)).toEqual(before);
    expect(view.dom.querySelectorAll('.cm-edit-photo')).toHaveLength(1);
  });

  it('読み込めない写真は、壊れた画像の印を出さずに消し、ほかの写真と編集のボタンは残す', () => {
    const { view, buttons } = create(`${photo}\n![次](/files/02/b.png)`);
    thumbnails(view)[0]?.dispatchEvent(new Event('error'));
    expect(shown(view)).toEqual(['/files/02/b.png']);
    expect(buttons()).toHaveLength(2);
  });

  it('同じ画像が並んでいても、前に書き足されても、押したほうの場所で開く', () => {
    const { view, edited, buttons } = create(`${photo} ${photo}`);
    view.dispatch({ changes: { from: 0, insert: '書き足し' } });
    parseView(view);
    buttons()[1]?.click();
    const from = view.state.doc.toString().lastIndexOf('/files/01/a.png');
    expect(edited).toHaveBeenCalledWith(
      expect.objectContaining({ url: '/files/01/a.png', from, to: from + 15 }),
    );
  });

  it('編集した画像を送っている間は、ボタンの代わりに進み具合を出す', () => {
    const { view, buttons } = create(photo);
    const from = photo.indexOf('/files/');
    const image = { from, to: from + 15, url: '/files/01/a.png' };
    view.dispatch(startImageReplacement('k', image));
    expect(buttons()).toEqual([]);
    expect(view.contentDOM.textContent).toBe(`${photo}アップロード中…`);
    const failed = failImageUpload(view.state, 'k', '通信状況を確認してください');
    if (failed) view.dispatch(failed);
    expect(view.contentDOM.textContent).toBe(`${photo}「a.png」をアップロードできませんでした`);
    const finished = finishImageUpload(view.state, 'k', {
      markdown: '![a](/files/02/a.png)',
      url: '/files/02/a.png',
    });
    if (finished) view.dispatch(finished);
    parseView(view);
    expect(view.contentDOM.textContent).toBe('![画面](/files/02/a.png)画像を編集');
  });
});

describe('ファイルの行の後ろの「本文の中に表示」「カードで表示」', () => {
  const card = '[資料.pdf](/files/0190c3a2-1111-7000-8000-00000000000a/a.pdf)';
  const create = (doc: string, extensions: Extension = []) => {
    const parent = document.createElement('div');
    document.body.append(parent);
    const view = new EditorView({
      doc,
      parent,
      extensions: [markdown(), history(), toggleEmbedButtons(t), extensions],
    });
    parseView(view);
    const buttons = () => [...view.dom.querySelectorAll<HTMLElement>('.cm-toggle-embed')];
    return { view, buttons, labels: () => buttons().map((button) => button.textContent) };
  };

  it.each([
    ['記法を常に表示', []],
    ['ライブプレビュー', livePreview],
  ])('%sで、押すと書き方を切り替え、1 回の取り消しで戻る。フォーカスは残る', (_, mode) => {
    const { view, buttons, labels } = create(`前\n\n${card}\n\n後`, mode);
    expect(labels()).toEqual(['本文の中に表示']);
    view.dispatch({ changes: { from: 0, insert: '書いた' }, userEvent: 'input.type' });
    parseView(view);
    buttons()[0]?.focus();
    buttons()[0]?.click();
    parseView(view);
    expect(view.state.doc.toString()).toBe(`書いた前\n\n!${card}\n\n後`);
    expect(labels()).toEqual(['カードで表示']);
    expect(document.activeElement).toBe(buttons()[0]);
    undo(view);
    parseView(view);
    expect(view.state.doc.toString()).toBe(`書いた前\n\n${card}\n\n後`);
    buttons()[0]?.click();
    parseView(view);
    buttons()[0]?.click();
    parseView(view);
    expect(view.state.doc.toString()).toBe(`書いた前\n\n${card}\n\n後`);
    view.destroy();
  });

  it('強制改行で並ぶ2件目をカードにしても1件目は埋め込みのまま。取り消せば改行も戻る', () => {
    const doc = `!${card}\\\n\\\n!${card}`;
    const { view, buttons, labels } = create(doc);
    expect(labels()).toEqual(['カードで表示', 'カードで表示']);
    buttons()[1]?.click();
    parseView(view);
    expect(view.state.doc.toString()).toBe(`!${card}\n\n${card}`);
    expect(labels()).toEqual(['カードで表示', '本文の中に表示']);
    undo(view);
    expect(view.state.doc.toString()).toBe(doc);
    view.destroy();
  });

  it('空行を入れると資料か説明がコードになるところだけ操作を出さない', () => {
    const file = '!' + card;
    const { view, labels } = create(
      [file + '\\\n\\\n    後', '前\n\t' + file, file + '\n   後'].join('\n\n'),
    );
    expect(labels()).toEqual(['空行を入れて本文の中に表示']);
    view.destroy();
  });

  it('外部画像と同じ段落にある資料は、段落を分けてからカードに切り替えられる', () => {
    const { view, buttons, labels } = create(`![写真](https://example.com/a.png)\n!${card}`);
    expect(labels()).toEqual(['空行を入れて本文の中に表示']);
    buttons()[0]?.click();
    parseView(view);
    expect(labels()).toEqual(['カードで表示']);
    view.destroy();
  });

  it('同じファイルが並んでいても、押したほうだけを切り替える', () => {
    const { view, buttons, labels } = create(`${card}\n\n${card}`);
    buttons()[1]?.click();
    parseView(view);
    expect(view.state.doc.toString()).toBe(`${card}\n\n!${card}`);
    expect(labels()).toEqual(['本文の中に表示', 'カードで表示']);
    view.destroy();
  });

  it('すぐ後ろで送れなかった添付の印より、前に出す', () => {
    const { view, labels } = create(
      card,
      pendingImages(() => 'b.heic', t),
    );
    view.dispatch(startImageUploads(['b'], view.state.doc.length, view.state.doc.length, 'input'));
    const failed = failImageUpload(view.state, 'b', '形式が違います');
    if (failed) view.dispatch(failed);
    expect(labels()).toEqual(['本文の中に表示']);
    expect(view.contentDOM.textContent).toBe(
      `${card}本文の中に表示「b.heic」をアップロードできませんでした`,
    );
    view.destroy();
  });

  it('読み取り専用の間は切り替えない', () => {
    const { view, buttons } = create(card, EditorState.readOnly.of(true));
    buttons()[0]?.click();
    expect(view.state.doc.toString()).toBe(card);
    view.destroy();
  });
});
