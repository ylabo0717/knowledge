// @vitest-environment jsdom
import { history, undo } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import {
  diagramFile,
  diagramImages,
  diagramXml,
  readDiagramMessage,
  startDiagramUpload,
} from './diagram';
import { finishImageUpload, pendingImages, replacing } from './pending-images';
import { parsed } from './testing/parsed-state';

describe('readDiagramMessage（図のエディターからの知らせ）', () => {
  it.each([
    ['{"event":"init"}', { event: 'init' }],
    ['{"event":"autosave","xml":"<mxfile/>"}', { event: 'autosave', xml: '<mxfile/>' }],
    ['{"event":"save","xml":"<mxfile/>"}', { event: 'save' }],
    [
      '{"event":"export","format":"xmlsvg","data":"data:image/svg+xml;base64,PHN2Zy8+"}',
      { event: 'export', data: 'data:image/svg+xml;base64,PHN2Zy8+' },
    ],
  ])('%s を読む', (data, message) => {
    expect(readDiagramMessage(data)).toEqual(message);
  });

  it.each([
    ['使わない知らせ', '{"event":"load"}'],
    ['SVG でない書き出し', '{"event":"export","data":"data:text/html;base64,PGI+"}'],
    ['JSON でない文字', 'ready'],
    ['文字でないもの', { event: 'init' }],
  ])('%s は読まない', (_, data) => {
    expect(readDiagramMessage(data)).toBeNull();
  });
});

it('書き出した図を、文字を保ったままファイルにする', async () => {
  const svg = '<svg><text>受注</text></svg>';
  const base64 = btoa(String.fromCharCode(...new TextEncoder().encode(svg)));
  const file = diagramFile(`data:image/svg+xml;base64,${base64}`, '図.drawio.svg');
  expect(await file.text()).toBe(svg);
  expect(file.name).toBe('図.drawio.svg');
  expect(file.type).toBe('image/svg+xml');
});

it('図の SVG から、編集用のデータを日本語のまま取り出す。図でない SVG は null', () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" content="&lt;mxfile&gt;&lt;diagram name=&quot;ページ-1&quot;/&gt;&lt;/mxfile&gt;"/>';
  expect(diagramXml(svg)).toBe('<mxfile><diagram name="ページ-1"/></mxfile>');
  expect(diagramXml('<svg xmlns="http://www.w3.org/2000/svg"/>')).toBeNull();
});

describe('diagramImages（本文の中の描き直せる図）', () => {
  it('添付の SVG の画像だけを、画像の終わりの位置と URL の場所で返す', () => {
    const doc = [
      '![図](/files/01a/%E5%9B%B3.drawio.svg)',
      '![写真](/files/01b/a.png)',
      '[図](/files/01c/b.svg)',
      '![外](https://example.com/files/01d/c.svg)',
      '`![図](/files/01e/d.svg)`',
      '文中の ![構成](/files/01f/e.svg "題") です',
    ].join('\n');
    const s = parsed(EditorState.create({ doc, extensions: [markdown()] }));
    const first = '/files/01a/%E5%9B%B3.drawio.svg';
    const last = '/files/01f/e.svg';
    const place = (url: string) => ({
      url,
      from: doc.indexOf(url),
      to: doc.indexOf(url) + url.length,
    });
    expect(diagramImages(s, 0, doc.length)).toEqual([
      { at: s.doc.line(1).to, ...place(first) },
      { at: doc.indexOf(' です'), ...place(last) },
    ]);
  });
});

describe('startDiagramUpload（描いた図を送り終えるまで待ち、本文に入れる）', () => {
  const OLD = '/files/01/old.svg';
  const NEW = '/files/02/new.svg';
  const state = (doc: string) =>
    EditorState.create({
      doc,
      extensions: [markdown(), history(), pendingImages(() => '', wordsIn('BodyEditor'))],
    });
  type Selection = { from: number; to: number } | null;
  const wait = (s: EditorState, replaced: string | null, selection: Selection) =>
    s.update(startDiagramUpload(s, 'k', replaced, selection)).state;
  const arrive = (s: EditorState) =>
    s.update(finishImageUpload(s, 'k', { markdown: `![図](${NEW})`, url: NEW }) ?? {}).state;
  const undone = (s: EditorState) => {
    let next = s;
    undo({ state: s, dispatch: (tr) => (next = tr.state) });
    return next;
  };

  it('新しい図は、カーソルの場所に選んでいた文字を置き換えて入れ、カーソルを後ろに置く', () => {
    const after = arrive(wait(state('前ここ後'), null, { from: 1, to: 3 }));
    expect(after.doc.toString()).toBe(`前![図](${NEW})後`);
    expect(after.selection.main.head).toBe(after.doc.length - 1);
  });

  it('本文をまだ触っていなければ、末尾に、前の行と空行を挟んで入れる', () => {
    expect(arrive(wait(state('本文'), null, null)).doc.toString()).toBe(`本文\n\n![図](${NEW})`);
  });

  it('描き直した図は、説明を変えずに URL だけを替える。同じ図を何度使っていてもすべて替え、1 回の取り消しで戻る', () => {
    const doc = `![全体の構成](${OLD})\n\n本文\n\n![](${OLD} "題")`;
    const waiting = wait(state(doc), OLD, { from: 0, to: 0 });
    expect(waiting.doc.toString()).toBe(doc);
    const after = arrive(waiting);
    expect(after.doc.toString()).toBe(`![全体の構成](${NEW})\n\n本文\n\n![](${NEW} "題")`);
    expect(undone(after).doc.toString()).toBe(doc);
  });

  it('待っている間は、本文にある同じ図のすべてを、待っていると見分けられる', () => {
    const doc = `![甲](${OLD}) ![乙](${OLD}) ![丙](/files/03/c.svg)`;
    const waiting = parsed(wait(state(doc), OLD, null));
    expect(
      diagramImages(waiting, 0, doc.length).map((image) => replacing(waiting, image) !== undefined),
    ).toEqual([true, true, false]);
  });

  it('構文の解析が間に合わないほど長い本文でも、末尾の図の URL を替える', () => {
    const long = '**本文** と `コード` の行\n\n'.repeat(40_000);
    const after = arrive(wait(state(`${long}![図](${OLD})`), OLD, null));
    expect(after.sliceDoc(long.length)).toBe(`![図](${NEW})`);
  });

  it('描いている間に本文からもとの図が消えていれば、新しい図として入れる', () => {
    expect(arrive(wait(state('本文'), OLD, { from: 2, to: 2 })).doc.toString()).toBe(
      `本文![図](${NEW})`,
    );
  });

  it('待っている間にもとの図が本文から消えたか替わったら、描いた図を失わないよう、その場所に新しい図として入れる', () => {
    const doc = `前\n![図](${OLD})\n後`;
    const image = doc.indexOf('![');
    const end = image + `![図](${OLD})`.length;
    const waiting = wait(state(doc), OLD, null);
    const deleted = waiting.update({ changes: { from: image, to: end } }).state;
    expect(arrive(deleted).doc.toString()).toBe(`前\n![図](${NEW})\n後`);
    // ほかの画面が、同じ図を先に描き直していた
    const url = doc.indexOf(OLD);
    const changed = waiting.update({ changes: { from: url + 7, to: url + 9, insert: '09' } }).state;
    expect(arrive(changed).doc.toString()).toBe(`前\n![図](${NEW})![図](/files/09/old.svg)\n後`);
  });
});
