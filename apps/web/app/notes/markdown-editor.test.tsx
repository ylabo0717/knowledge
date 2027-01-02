// @vitest-environment jsdom
import { IMAGE_MAX_BYTES } from '@knowledge/contract';
import { renderNote } from '@knowledge/markdown';
import { ORPCError } from '@orpc/client';
import { EditorView } from 'codemirror';
import { Activity, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { upload, photoRefused, sendUsage } = vi.hoisted(() => ({
  upload: vi.fn(),
  sendUsage: vi.fn(),
  /** 確定した画像を本文に入れられないわけ（入れられれば null）を受け取る */
  photoRefused: vi.fn<(reason: string | null) => void>(),
}));
vi.mock('../../lib/usage-recorder', () => ({ newUsageId: () => 'id', sendUsage }));
vi.mock('../../lib/api', () => ({ browserApi: { attachments: { upload } } }));
// 上限を超える図を軽く作れるよう、上限を小さくする
vi.mock('@knowledge/contract', async (original) => ({
  ...(await original<typeof import('@knowledge/contract')>()),
  IMAGE_MAX_BYTES: 1024,
}));

// jsdom には canvas がないので、画像の編集は、決まった画像を確定するだけの偽物にする（本物は photo-dialog.test.tsx と E2E テストで確かめる）
vi.mock('./photo-dialog', () => ({
  PhotoDialog: ({ url, onSave }: { url: string; onSave: (file: File) => string | null }) => (
    <button type="button" onClick={() => photoRefused(onSave(new File(['edited'], 'a.png')))}>
      {url} の編集を反映
    </button>
  ),
}));

import { WithMessages } from '../../i18n/testing';
import { finishImageUpload, startImageUploads } from '../../lib/pending-images';
import { richMarkdown } from '../../lib/rich-markdown';
import * as richPaste from '../../lib/rich-paste';
import { parseView } from '../../lib/testing/parsed-state';
import { BodyCopy } from '../body-copy';
import { MarkdownEditor } from './markdown-editor';

let root: Root;
let container: HTMLElement;
/** 止めてあるアップロードに応答を返す */
let answer: () => void;
const uploadsChanged = vi.fn();
const editorOf = (initialDoc: string, readOnly = false) => (
  <WithMessages>
    <MarkdownEditor
      writer="u"
      fileMaxMib={50}
      key={initialDoc}
      initialDoc={initialDoc}
      mode="source"
      readOnly={readOnly}
      onChange={() => {}}
      onUploadsChange={uploadsChanged}
      ref={null}
    />
  </WithMessages>
);
const editorView = () => {
  const editor = document.querySelector<HTMLElement>('.cm-editor');
  const view = editor && EditorView.findFromDOM(editor);
  if (!view) throw new Error('エディターがない');
  return view;
};
/** 画面を操作し、変わった本文の表や画像にボタンが出るところまで進める */
const step = async (operate: () => void) => {
  await act(async () => operate());
  await act(async () => parseView(editorView()));
};
const render = (initialDoc: string) => step(() => root.render(editorOf(initialDoc)));
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  upload.mockReset();
  upload.mockReturnValue(
    new Promise((resolve) => {
      answer = () =>
        resolve({
          filename: '図.drawio.svg',
          url: '/files/01/a.svg',
          contentType: 'image/svg+xml',
        });
    }),
  );
  // jsdom は文字の位置を測れない
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await render('本文です');
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const pasteFiles = (files: File[]) =>
  step(() => {
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.assign(paste, { clipboardData: { files, types: ['Files'], getData: () => '' } });
    editorView().contentDOM.dispatchEvent(paste);
  });

it('挿入できなかった理由を長い原稿の下まで移動せずに読めるよう、本文より前に出す', async () => {
  await pasteFiles([new File([], '空.pdf')]);
  const alert = document.querySelector('[role="alert"]');
  expect(alert?.compareDocumentPosition(editorView().contentDOM)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
});

it('空のファイルは容量超過に数えず、上限を超えたファイルと一緒なら一度だけ記録する', async () => {
  const empty = new File([], '空.pdf');
  const large = new File([new Uint8Array(IMAGE_MAX_BYTES + 1)], '大.png', { type: 'image/png' });
  await pasteFiles([empty]);
  expect(sendUsage).not.toHaveBeenCalled();
  await pasteFiles([empty, large]);
  expect(sendUsage).toHaveBeenCalledTimes(1);
  expect(sendUsage).toHaveBeenCalledWith(expect.objectContaining({ code: 'FILE_TOO_LARGE' }));
});

describe('まとめて添付した写真のうち、送れないものがあるとき', () => {
  const photo = (name: string) => new File([name], name, { type: 'image/jpeg' });
  const marks = () => [...document.querySelectorAll('.cm-upload-failed')].map((m) => m.textContent);
  const rows = () => [...document.querySelectorAll('li [role="alert"]')].map((r) => r.textContent);

  it('失敗した写真の名前を本文の中にも出し、成功した写真とその「画像を編集」の後ろに置く', async () => {
    upload.mockImplementation(async ({ file }: { file: File }) => {
      if (file.name.endsWith('.HEIC')) throw new Error('offline');
      return { filename: file.name, url: `/files/01/${file.name}`, contentType: 'image/jpeg' };
    });
    await pasteFiles([photo('IMG_1001.jpg'), photo('IMG_2000.HEIC'), photo('IMG_1002.jpg')]);
    await step(() => {});
    expect(marks()).toEqual(['「IMG_2000.HEIC」をアップロードできませんでした']);
    const [line] = [...document.querySelectorAll('.cm-line')].filter((l) =>
      l.querySelector('.cm-upload-failed'),
    );
    expect(line?.textContent).toBe(
      '![IMG_1001](/files/01/IMG_1001.jpg)画像を編集「IMG_2000.HEIC」をアップロードできませんでした',
    );
  });

  it('通信が戻ったら、届かなかった写真だけを送り直す。ほかの人が編集している間に戻ったら、書けるようになってから送る', async () => {
    const online = () => step(() => window.dispatchEvent(new Event('online')));
    upload.mockImplementation(async ({ file }: { file: File }) => {
      if (file.name === '大きい.jpg') throw new ORPCError('PAYLOAD_TOO_LARGE', { status: 413 });
      throw new TypeError('Failed to fetch');
    });
    await pasteFiles([photo('圏外.jpg'), photo('大きい.jpg')]);
    upload.mockImplementation(async ({ file }: { file: File }) => ({
      filename: file.name,
      url: `/files/01/${file.name}`,
      contentType: 'image/jpeg',
    }));
    await step(() => root.render(editorOf('本文です', true)));
    await online();
    expect(upload).toHaveBeenCalledTimes(2);
    await step(() => root.render(editorOf('本文です')));
    await online();
    expect(upload).toHaveBeenCalledTimes(3);
    expect(editorView().state.doc.toString()).toContain('![圏外](/files/01/圏外.jpg)');
    expect(marks()).toEqual(['「大きい.jpg」をアップロードできませんでした']);
  });

  it('閉じたコメントなどの欄の写真は、通信が戻っても送らず、戻るのを待つ見張りも残さない', async () => {
    const watches = new Set<unknown>();
    const { addEventListener, removeEventListener } = window;
    vi.stubGlobal('addEventListener', (...args: Parameters<typeof addEventListener>) => {
      if (args[0] === 'online') watches.add(args[1]);
      addEventListener.apply(window, args);
    });
    vi.stubGlobal('removeEventListener', (...args: Parameters<typeof removeEventListener>) => {
      if (args[0] === 'online') watches.delete(args[1]);
      removeEventListener.apply(window, args);
    });
    let fail = (_: Error) => {};
    upload.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    await pasteFiles([photo('圏外.jpg'), photo('送信中.jpg')]);
    expect(watches.size).toBe(2);
    await act(async () => root.render(null));
    await act(async () => fail(new TypeError('Failed to fetch')));
    await act(async () => window.dispatchEvent(new Event('online')));
    expect(upload).toHaveBeenCalledTimes(2);
    expect(watches.size).toBe(0);
  });

  describe('コメントなどの欄が、ページごと隠れてまた出たとき', () => {
    const show = (shown: boolean) =>
      act(async () =>
        root.render(
          <Activity mode={shown ? 'visible' : 'hidden'}>{editorOf('本文です')}</Activity>,
        ),
      );
    const online = () => act(async () => window.dispatchEvent(new Event('online')));
    let fail: () => Promise<void>;
    beforeEach(async () => {
      await show(true);
      upload.mockReturnValueOnce(
        new Promise((_, reject) => {
          fail = () => act(async () => reject(new TypeError('Failed to fetch')));
        }),
      );
      await pasteFiles([photo('圏外.jpg')]);
      upload.mockResolvedValue({
        filename: '圏外.jpg',
        url: '/files/01/圏外.jpg',
        contentType: 'image/jpeg',
      });
    });
    const inserted = () =>
      editorView().state.doc.toString().includes('![圏外](/files/01/圏外.jpg)');

    it.each(['隠れる前', '隠れている間', 'また出たあと'])(
      '%sに失敗した写真は、隠れている間に通信が戻っていれば送り直す',
      async (failed) => {
        if (failed === '隠れる前') await fail();
        await show(false);
        if (failed === '隠れている間') await fail();
        await online();
        expect(upload).toHaveBeenCalledTimes(1);
        await show(true);
        if (failed === 'また出たあと') await fail();
        expect(upload).toHaveBeenCalledTimes(2);
        expect(inserted()).toBe(true);
      },
    );

    it.each(['隠れる前', '隠れている間', 'また出たあと'])(
      '%sに失敗した写真は、通信が戻るまで送り直さない',
      async (failed) => {
        if (failed === '隠れる前') await fail();
        await show(false);
        if (failed === '隠れている間') await fail();
        await show(true);
        if (failed === 'また出たあと') await fail();
        expect(upload).toHaveBeenCalledTimes(1);
        await online();
        expect(upload).toHaveBeenCalledTimes(2);
        expect(inserted()).toBe(true);
      },
    );
  });

  it('API の手前の中継が止まっているときは、通信が戻るのを待たずに、人に再試行してもらう', async () => {
    upload.mockRejectedValue(new Error('HTTP 502'));
    await pasteFiles([photo('現場.jpg')]);
    expect(container.textContent).not.toContain('自動で再試行します');
    await step(() => window.dispatchEvent(new Event('online')));
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('同じ名前の写真がいくつも送れなくても、何つ目かで見分けられ、選んだ 1 つだけを取り消せる', async () => {
    upload.mockRejectedValue(new Error('offline'));
    await pasteFiles([photo('image.jpg'), photo('image.jpg')]);
    await pasteFiles([photo('image.jpg')]);
    const names = ['image.jpg', 'image.jpg（2 つ目）', 'image.jpg（3 つ目）'];
    const shown = (left: string[]) => left.map((n) => `「${n}」をアップロードできませんでした`);
    expect(marks()).toEqual(shown(names));
    expect(rows().map((row) => row?.split('。')[0])).toEqual(shown(names));
    await press('「image.jpg（2 つ目）」の添付を取り消す');
    expect(marks()).toEqual(shown(['image.jpg', 'image.jpg（3 つ目）']));
  });
});

const body = () => document.querySelector('.cm-content')?.textContent;
const dialog = () => document.querySelector('[role="dialog"]');
const press = (name: string) =>
  step(() => {
    const button = [...document.querySelectorAll('button')].find(
      (b) => b.getAttribute('aria-label') === name || b.textContent === name,
    );
    if (button === undefined) throw new Error(`「${name}」のボタンがない`);
    button.click();
  });
/** 図のエディターの枠からの知らせ */
const fromEditor = (message: object) =>
  act(async () => {
    const source = document.querySelector('iframe')?.contentWindow;
    window.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message), source }));
  });

const exported = (svg: string) => ({
  event: 'export',
  data: `data:image/svg+xml;base64,${btoa(svg)}`,
});
/** 図を描いて確定し、書き出しを待つ所まで進める */
async function drawAndConfirm() {
  await press('図を描く');
  await fromEditor({ event: 'init' });
  await fromEditor({ event: 'autosave', xml: '<mxfile/>' });
  await press('本文に挿入');
}

it('保存できない文字（NUL など）を含む文字を本文に入れても、取り除いて入れる', async () => {
  await step(() => editorView().dispatch({ changes: { from: 0, insert: '題\0と' } }));
  expect(body()).toBe('題と本文です');
});

const BEING_EDITED = 'ほかの人が編集しているため、本文に反映できませんでした';

const attachFileButton = () =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === 'ファイルを添付');

it('何をどうやって添付できるかを、欄の下のボタンと案内で見せる。上限は管理者が決めた値を出す', async () => {
  const button = attachFileButton();
  const guide = button?.parentElement;
  for (const word of ['画像', '動画', 'PDF', 'Office', 'HTML', 'ドロップ']) {
    expect(guide?.textContent).toContain(word);
  }

  const help = guide?.querySelector<HTMLElement>('[aria-label="添付できるファイルと上限"]');
  await act(async () => help?.click());
  expect(document.body.textContent).toContain('50 MB まで');

  const picker = document.querySelector<HTMLInputElement>('input[type="file"]');
  const opened = vi.fn();
  picker?.addEventListener('click', opened);
  await act(async () => button?.click());
  expect(opened).toHaveBeenCalledTimes(1);
});

it('ほかの人が編集している間は、欄の下のボタンからも添付できない', async () => {
  await step(() => root.render(editorOf('本文です', true)));
  const button = attachFileButton();
  const opened = vi.fn();
  document.querySelector('input[type="file"]')?.addEventListener('click', opened);
  expect(button).toBeDefined();
  await act(async () => button?.click());
  expect(opened).not.toHaveBeenCalled();
});

it('コメントでは、送信までの Tab の回数を増やさないよう、上限の案内だけを出す', async () => {
  await step(() =>
    root.render(
      <WithMessages>
        <MarkdownEditor
          writer="u"
          fileMaxMib={50}
          initialDoc=""
          mode="source"
          readOnly={false}
          commentOn="n"
          onChange={() => {}}
          onUploadsChange={uploadsChanged}
          ref={null}
        />
      </WithMessages>,
    ),
  );
  expect(attachFileButton()).toBeUndefined();
  expect(document.body.textContent).toContain('50 MB まで添付できます。');
});

describe('図を描いて確定したとき', () => {
  it('描いている間にほかの人が編集を始めたら、閉じずにわけを出し、書けるようになればもう一度確定できる', async () => {
    await drawAndConfirm();
    await step(() => root.render(editorOf('本文です', true)));
    await fromEditor(exported('<svg/>'));
    expect(dialog()?.textContent).toContain(BEING_EDITED);
    expect(upload).not.toHaveBeenCalled();
    await step(() => root.render(editorOf('本文です')));
    await press('本文に挿入');
    await fromEditor(exported('<svg/>'));
    expect(dialog()).toBeNull();
    expect(upload).toHaveBeenCalledOnce();
  });

  it('貼った画像と同じに、閉じて書き続けられ、届くと本文に入れる', async () => {
    await drawAndConfirm();
    await fromEditor(exported('<svg/>'));
    expect(dialog()).toBeNull();
    // 図の行にフォーカスがあれば「挿入」も並ぶので、後ろは見ない
    expect(body()).toContain('本文ですアップロード中…');
    expect(uploadsChanged).toHaveBeenLastCalledWith({ uploading: 1, failed: 0 });
    await step(() => answer());
    expect(body()).toContain('![図](/files/01/a.svg)');
    expect(uploadsChanged).toHaveBeenLastCalledWith({ uploading: 0, failed: 0 });
  });

  it('送れなければわけを残し、「再試行」で描き直さずに送り直せる。取り消せば、届いても入れない', async () => {
    upload.mockRejectedValueOnce(new Error('offline'));
    await drawAndConfirm();
    await fromEditor(exported('<svg/>'));
    expect(container.querySelector('li')?.textContent).toContain('アップロードできませんでした');
    await press('「図.drawio.svg」を再試行');
    expect(await upload.mock.lastCall?.[0].file.text()).toBe('<svg/>');
    expect(upload.mock.lastCall?.[1].context.writer).toBe('u');
    await press('「図.drawio.svg」の添付を取り消す');
    await step(() => answer());
    expect(editorView().state.doc.toString()).not.toContain('図');
  });

  it('書き出しを待つ間に破棄したら、あとで書き出せても入れない', async () => {
    await drawAndConfirm();
    const late = document.querySelector('iframe')?.contentWindow;
    await press('キャンセル');
    await press('破棄する');
    expect(dialog()).toBeNull();
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify(exported('<svg/>')),
          source: late ?? null,
        }),
      );
    });
    expect(upload).not.toHaveBeenCalled();
    expect(body()).toBe('本文です');
  });

  it('アップロードの上限を超える図は、送らずにわけを出し、描いた図を残す', async () => {
    await drawAndConfirm();
    await fromEditor(exported('x'.repeat(IMAGE_MAX_BYTES + 1)));
    expect(upload).not.toHaveBeenCalled();
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain('大きすぎます');
    // 減らして、もう一度確定できる
    await press('本文に挿入');
    await fromEditor(exported('<svg/>'));
    expect(dialog()).toBeNull();
  });

  it('描き直した図は、届くまで元の図のまま待っていると知らせ、届くとその図をすべて替える', async () => {
    const old = '![全体の構成](/files/00/old.svg)';
    vi.stubGlobal('fetch', async () => new Response('<svg content="&lt;mxfile/&gt;"/>'));
    await render(`${old} と ${old}`);
    await press('図を編集');
    await fromEditor({ event: 'init' });
    await fromEditor({ event: 'autosave', xml: '<mxfile/>' });
    await press('変更を反映');
    await fromEditor(exported('<svg/>'));
    expect(body()).toBe(`${old}アップロード中… と ${old}アップロード中…`);
    await step(() => answer());
    const next = '![全体の構成](/files/01/a.svg)図を編集';
    expect(body()).toBe(`${next} と ${next}`);
  });
});

describe('表を編集', () => {
  const lines = () => [...document.querySelectorAll('.cm-line')].map((line) => line.textContent);
  const cell = (label: string) => {
    const field = document.querySelector(`textarea[aria-label="${label}"]`);
    if (!(field instanceof HTMLTextAreaElement)) throw new Error(`「${label}」のセルがない`);
    return field;
  };
  /** React が気づくよう、欄の値を書き換えて input を知らせる */
  const type = (label: string, text: string) =>
    act(async () => {
      const field = cell(label);
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        field,
        text,
      );
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const key = async (label: string, name: string, init: KeyboardEventInit = {}) => {
    // jsdom はダイアログの中にフォーカスを移さないので、移った知らせだけを送る
    await act(async () => cell(label).dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
    await act(async () => {
      cell(label).dispatchEvent(
        new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init }),
      );
    });
  };
  beforeEach(() => render('前\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n後'));

  it('セルを変えて行を足し、「変更を反映」で本文に戻して閉じる', async () => {
    await press('表を編集');
    await type('1行目、1列目', 'x\ny');
    await key('1行目、2列目', 'Tab');
    await type('2行目、1列目', 'z');
    await press('変更を反映');
    expect(dialog()).toBeNull();
    expect(lines()).toEqual([
      '前',
      '',
      '| a | b |',
      '| --- | --- |表を編集',
      '| x<br>y | 2 |',
      '| z |  |',
      '',
      '後',
    ]);
  });

  it('日本語の変換中の Enter では移らない', async () => {
    await press('表を編集');
    await key('1行目、1列目', 'Enter', { isComposing: true });
    // Safari は、変換を確定する Enter を変換が終わったあとに keyCode 229 で送る
    await key('1行目、1列目', 'Enter', { keyCode: 229 });
    expect(document.querySelectorAll('textarea')).toHaveLength(4);
    await key('1行目、1列目', 'Enter');
    expect(document.querySelectorAll('textarea')).toHaveLength(6);
  });

  /** ダイアログを開いている間に、本文の text のすぐ前か後ろに文字を足す（添付が届いたときなど） */
  const addToBody = (text: string, change: { at: 'start' | 'end'; insert: string }) =>
    step(() => {
      const view = editorView();
      const start = view.state.doc.toString().indexOf(text);
      const from = change.at === 'start' ? start : start + text.length;
      view.dispatch({ changes: { from, insert: change.insert } });
    });

  it('開いている間に表のすぐ前と後ろの本文が変わっても、同じ表に戻す', async () => {
    await press('表を編集');
    await type('1行目、1列目', 'x');
    await addToBody('| a | b |', { at: 'start', insert: '画像\n\n' });
    await addToBody('| 1 | 2 |', { at: 'end', insert: '\n\n添付' });
    await press('変更を反映');
    expect(dialog()).toBeNull();
    expect(lines()).toEqual([
      '前',
      '',
      '画像',
      '',
      '| a | b |',
      '| --- | --- |表を編集',
      '| x | 2 |',
      '',
      '添付',
      '',
      '後',
    ]);
  });

  it('編集した画像を送っている間に、ほかのセルを変えて反映しても、その画像を替える', async () => {
    const photo = '![画面](/files/01/a.png)';
    await render(`| a | b |\n| --- | --- |\n| ${photo} | ${photo} |\n| c | d |`);
    await press('画像を編集');
    await press('/files/01/a.png の編集を反映');
    await press('表を編集');
    await type('2行目、2列目', 'D');
    await press('変更を反映');
    await step(() => answer());
    expect(lines().slice(2)).toEqual([
      `| ![画面](/files/01/a.svg)図を編集 | ${photo}画像を編集 |`,
      '| c | D |',
    ]);
  });

  it('セルにいくつも貼っても、行を割らずに空白で並べる', async () => {
    await render('| a |\n| --- |\n| b |');
    const view = editorView();
    await step(() => view.dispatch({ selection: { anchor: view.state.doc.length - 2 } }));
    const files = ['1.png', '2.png'].map((name) => new File(['x'], name, { type: 'image/png' }));
    await pasteFiles(files);
    await step(() => answer());
    const image = '![図](/files/01/a.svg)';
    expect(view.state.doc.toString()).toBe(`| a |\n| --- |\n| b${image} ${image} |`);
  });

  it('表に貼った画像を送っている間に、その上と下の行を変えて反映しても、貼ったセルに入れる', async () => {
    await render('| a |\n| --- |\n| b |\n| 図 |\n| c |');
    const at = editorView().state.doc.toString().indexOf('図') + 1;
    await step(() => editorView().dispatch(startImageUploads(['k'], at, at, 'input.paste')));
    await press('表を編集');
    await type('1行目、1列目', 'B');
    await type('3行目、1列目', 'C');
    await press('変更を反映');
    await step(() => {
      const view = editorView();
      const spec = finishImageUpload(view.state, 'k', {
        markdown: '![](/files/01/a.svg)',
        url: '',
      });
      if (spec === null) throw new Error('待っている画像がない');
      view.dispatch(spec);
    });
    expect(editorView().state.doc.toString()).toBe(
      '| a |\n| --- |\n| B |\n| 図![](/files/01/a.svg) |\n| C |',
    );
  });

  it('開いている間に表が変わったら、上書きせずに知らせ、変えた内容を残す', async () => {
    await press('表を編集');
    await type('1行目、1列目', 'x');
    await addToBody('| 1 | 2', { at: 'end', insert: '3' });
    await press('変更を反映');
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('反映できませんでした');
    expect(cell('1行目、1列目').value).toBe('x');
    expect(lines()).toContain('| 1 | 23 |');
  });

  it('変えたまま閉じるときは確かめ、破棄すると本文を変えない', async () => {
    const before = lines();
    await press('表を編集');
    await type('見出し、1列目', 'x');
    await press('キャンセル');
    expect(dialog()).not.toBeNull();
    await press('破棄する');
    expect(dialog()).toBeNull();
    expect(lines()).toEqual(before);
  });
});
describe('画像を編集して確定したとき', () => {
  it('ページごと隠れたあとに届かなかった画像は、隠れている間に通信が戻っても送らず、また出たときに送る', async () => {
    const show = (shown: boolean) =>
      act(async () =>
        root.render(
          <Activity mode={shown ? 'visible' : 'hidden'}>
            {editorOf('![画面](/files/01/a.png)')}
          </Activity>,
        ),
      );
    await show(true);
    await step(() => {});
    await press('画像を編集');
    const save = [...document.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('の編集を反映'),
    );
    await show(false);
    upload.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await act(async () => save?.click());
    expect(upload).toHaveBeenCalledTimes(1);
    await act(async () => window.dispatchEvent(new Event('online')));
    expect(upload).toHaveBeenCalledTimes(1);
    await show(true);
    expect(upload).toHaveBeenCalledTimes(2);
  });

  const photo = '![画面](/files/01/a.png)';
  /** 画像を編集して確定し、アップロードの応答を待つ所まで進める */
  async function editPhoto() {
    await render(`${photo} と ${photo}`);
    await press('画像を編集');
    await press('/files/01/a.png の編集を反映');
  }

  it('届くまでは元の画像のまま待っていると知らせ、届くと編集した画像だけを替える', async () => {
    await editPhoto();
    expect(body()).toBe(`${photo}アップロード中… と ${photo}画像を編集`);
    expect(uploadsChanged).toHaveBeenLastCalledWith({ uploading: 1, failed: 0 });
    await step(() => answer());
    expect(body()).toBe(`![画面](/files/01/a.svg)図を編集 と ${photo}画像を編集`);
    expect(uploadsChanged).toHaveBeenLastCalledWith({ uploading: 0, failed: 0 });
  });

  it('反映後に残る元画像の場所を数え、追記後の現在の本文で順に移動する', async () => {
    const url = '/files/01998fd4-4093-754e-8ac6-d08bd1541ac9/a.png';
    const updated = '/files/01998fd4-4093-754e-8ac6-d08bd1541ace/a.png';
    const rest = `![再掲](${url}) と [リンク](${url})`;
    await render(`![注釈](${url})\n\n${rest}`);
    await press('画像を編集');
    await press(`${url} の編集を反映`);
    const view = editorView();
    expect(container.textContent).not.toContain('次の元画像へ');
    await step(() => answer());
    expect(container.textContent).toContain(
      '元画像のパスが本文に 2 か所残っています。ほかの箇所も編集するか確認してください。',
    );
    await step(() => view.dispatch({ changes: { from: 0, insert: '追記\n' } }));
    const doc = view.state.doc.toString();
    expect(doc.endsWith(rest)).toBe(true);
    for (const at of [doc.indexOf(url), doc.lastIndexOf(url), doc.indexOf(url)]) {
      await press('次の元画像へ');
      expect(view.state.selection.main.head).toBe(at);
      expect(view.state.doc.toString()).toBe(doc);
    }
    await step(() =>
      view.dispatch({ changes: { from: 0, to: doc.length, insert: `![反映済み](${updated})` } }),
    );
    expect(container.textContent).not.toContain('次の元画像へ');
  });

  it('送った割合を出し、応答が届くまでは 100% にしない。送り直すと割合を出し直す', async () => {
    let fail = () => {};
    upload.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = () => reject(new Error('offline'));
      }),
    );
    await editPhoto();
    const row = () => container.querySelector('li')?.textContent;
    const sent = (ratio: number) =>
      act(async () => upload.mock.lastCall?.[1].context.onUploadProgress(ratio));
    expect(row()).toContain('「a.png」をアップロード中…添付を取り消す');
    await sent(0.409);
    expect(row()).toContain('「a.png」をアップロード中… 40%');
    expect(body()).toContain(`${photo}アップロード中… 40%`);
    await sent(1);
    expect(row()).toContain('「a.png」をアップロード中… 99%');
    await act(async () => fail());
    await press('「a.png」を再試行');
    expect(row()).toContain('「a.png」をアップロード中…添付を取り消す');
  });

  it('送信中に編集元を消したら、同じ画像が残っていても元画像の案内を出さない', async () => {
    await editPhoto();
    const view = editorView();
    await step(() => view.dispatch({ changes: { from: 0, to: photo.length } }));
    await step(() => answer());
    expect(view.state.doc.toString()).toBe(` と ${photo}`);
    expect(container.textContent).toContain('編集した画像を反映できませんでした');
    expect(container.textContent).not.toContain('次の元画像へ');
  });

  it('送れなければ元の画像とわけを残し、「再試行」で編集し直さずに送り直せる', async () => {
    upload.mockRejectedValueOnce(new Error('offline'));
    await editPhoto();
    expect(body()).toContain(`${photo}「a.png」をアップロードできませんでした`);
    expect(container.textContent).not.toContain('次の元画像へ');
    await press('「a.png」を再試行');
    await step(() => answer());
    expect(body()).toContain('![画面](/files/01/a.svg)');
    expect(await upload.mock.lastCall?.[0].file.text()).toBe('edited');
  });

  it('開いている間にほかの人が編集を始めたら、閉じずにわけを返し、書けるようになれば入れる', async () => {
    await render(photo);
    await press('画像を編集');
    await step(() => root.render(editorOf(photo, true)));
    await press('/files/01/a.png の編集を反映');
    expect(photoRefused).toHaveBeenLastCalledWith(expect.stringContaining(BEING_EDITED));
    expect(upload).not.toHaveBeenCalled();
    await step(() => root.render(editorOf(photo)));
    await press('/files/01/a.png の編集を反映');
    expect(photoRefused).toHaveBeenLastCalledWith(null);
    expect(upload).toHaveBeenCalledOnce();
  });

  it('編集の画面を読み込む間に読み取り専用になったら、編集を捨てることになるので開かない', async () => {
    await render(photo);
    // 読み込みの応答は、押したのと読み取り専用になったのより後に届く
    act(() => document.querySelector<HTMLElement>('.cm-content button')?.click());
    act(() => root.render(editorOf(photo, true)));
    await act(async () => void (await import('./photo-dialog')));
    expect(container.textContent).not.toContain('の編集を反映');
    // 読み取り専用でなくなれば、また開ける
    await render(photo);
    await press('画像を編集');
    expect(container.textContent).toContain('/files/01/a.png の編集を反映');
  });
});

it('画像の編集を読み込めなければ、わけを出す', async () => {
  vi.resetModules();
  vi.doMock('./photo-dialog', () => {
    throw new Error('読み込めない');
  });
  await render('![画面](/files/01/b.png)');
  await press('画像を編集');
  // 部品の読み込みが失敗し終えるまで待つ
  await act(async () => void (await import('./photo-dialog').catch(() => {})));
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    '画像の編集を開始できませんでした',
  );
});

const pressTab = (shiftKey = false) =>
  step(() => {
    editorView().contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true, shiftKey }),
    );
  });

it.each([
  ['リスト', '- 親\n- 子', 7, '- 親\n  - 子'],
  ['コードブロック', '```\nabc\n```', 4, '```\n  abc\n```'],
])('%sでは Tab と Shift+Tab で字下げを変えられる', async (_, doc, anchor, indented) => {
  await render(doc);
  const view = editorView();
  await step(() => view.dispatch({ selection: { anchor } }));
  await pressTab();
  expect(view.state.doc.toString()).toBe(indented);
  await pressTab(true);
  expect(view.state.doc.toString()).toBe(doc);
});

it('本文とリストをまたぐ選択は、どちらから選んでも Tab で字下げしない', async () => {
  const doc = '文章\n\n- 項目';
  await render(doc);
  const view = editorView();
  for (const anchor of [0, doc.length]) {
    await step(() => view.dispatch({ selection: { anchor, head: doc.length - anchor } }));
    await pressTab();
    expect(view.state.doc.toString()).toBe(doc);
  }
});

it('リストの次の空行の先頭まで選ぶと、選んだ項目だけを字下げする', async () => {
  const list = '- 親\n- 子\n';
  await render(`${list}\n本文`);
  const view = editorView();
  await step(() => view.dispatch({ selection: { anchor: 0, head: list.length } }));
  await pressTab();
  expect(view.state.doc.toString()).toBe('  - 親\n  - 子\n\n本文');
});

it.each(['- ', '1. '])('項目の間に空行のあるリストも全体を字下げできる（%s）', async (mark) => {
  const doc = `${mark}a\n\n${mark}b`;
  await render(doc);
  const view = editorView();
  await step(() => view.dispatch({ selection: { anchor: 0, head: doc.length } }));
  await pressTab();
  expect(view.state.doc.toString()).toBe(`  ${mark}a\n  \n  ${mark}b`);
  await pressTab(true);
  expect(view.state.doc.toString()).toBe(doc);
});

async function pasteTable(text: string, html: string, prefix = '前') {
  await render(`${prefix}後`);
  await step(() => {
    editorView().dispatch({ selection: { anchor: prefix.length } });
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.assign(paste, {
      clipboardData: { files: [], getData: (mime: string) => (mime === 'text/html' ? html : text) },
    });
    editorView().contentDOM.dispatchEvent(paste);
  });
}

it('1 列なら表にしなかった理由を知らせて原文を残す', async () => {
  await pasteTable('品名\n設定', '<table><tr><th>品名</th></tr><tr><td>設定</td></tr></table>');
  expect(document.body.textContent).toContain('1 列のため文字のまま貼り付けました');
  expect(editorView().state.doc.toString()).toBe('前品名\n設定後');
});

it('表にした直後に原文に戻しても、前後の文を残して選び直せる', async () => {
  await pasteTable(
    '部品\t数\n弁\t2',
    '<table><tr><td>部品</td><td>数</td></tr><tr><td>弁</td><td>2</td></tr></table>',
  );
  await press('2行 × 2列を表にする');
  expect(document.body.textContent).toContain('表に変換しました');
  await press('変換前の文字に戻す');
  expect(editorView().state.doc.toString()).toBe('前部品\t数\n弁\t2後');
  await press('2行 × 2列を表にする');
  expect(editorView().state.doc.toString()).toBe(
    '前\n\n| 部品 | 数 |\n| --- | --- |\n| 弁 | 2 |\n\n後',
  );
});

it('表を変換したあとで画像を添付したら、画像を取り消さないよう案内を閉じる', async () => {
  await pasteTable(
    '部品\t数\n弁\t2',
    '<table><tr><td>部品</td><td>数</td></tr><tr><td>弁</td><td>2</td></tr></table>',
  );
  await press('2行 × 2列を表にする');
  expect(document.body.textContent).toContain('変換前の文字に戻す');
  await step(() => editorView().dispatch(startImageUploads(['k'], 0, 0, 'input.paste')));
  expect(document.body.textContent).not.toContain('変換前の文字に戻す');
});

const examples = '項目\t値\n係数\t102\n使用中止\tB-21\n識別子\t__init__\n見本\t[[製造用語]]';
const exampleTable =
  '<table><tr><th>項目</th><th>値</th></tr><tr><td>係数</td><td>10<sup>2</sup></td></tr><tr><td>使用中止</td><td><del>B-21</del></td></tr><tr><td>識別子</td><td>__init__</td></tr><tr><td>見本</td><td>[[製造用語]]</td></tr></table>';
async function publishedPaste() {
  const result = await renderNote(editorView().state.doc.toString(), {
    resolveTitle: () => '0190c3a2-1111-7000-8000-00000000000a',
  });
  return { links: result.links, doc: new DOMParser().parseFromString(result.html, 'text/html') };
}

it.each([false, true])(
  '貼った直後と表から戻した後に、書式とリンクの違いを示し、見本なら記号を保つ（表から戻す %s）',
  async (restore) => {
    await pasteTable(examples, exampleTable);
    if (restore) {
      await press('5行 × 2列を表にする');
      expectRestoreHint('戻すと上付きや取り消し線が消えます');
      expect(document.body.textContent).toContain('リンクになり、相手に通知');
      await press('変換前の文字に戻す');
    }
    expect(document.body.textContent).toContain('上付き');
    expect(document.body.textContent).toContain('取り消し線');
    expect(document.body.textContent).toContain('リンクになり、相手に通知');
    await press('コードにする');
    expectRestoreHint('戻すとコードの囲みが外れます');
    const code = await publishedPaste();
    expect(code.doc.querySelector('pre code')?.textContent).toBe(`${examples}\n`);
    expect(code.links).toEqual([]);
    expect(code.doc.querySelector('a')).toBeNull();

    await press('変換前の文字に戻す');
    expect(editorView().state.doc.toString()).toBe(`前${examples}後`);
    await press('5行 × 2列を表にする');
    const table = await publishedPaste();
    expect(table.doc.querySelector('del')?.textContent).toBe('B-21');
    expect([...table.doc.querySelectorAll('td:last-child')].map((c) => c.textContent)).toEqual([
      '10^2',
      'B-21',
      '__init__',
      '[[製造用語]]',
    ]);
    expect(table.links).toEqual([]);
    await press('変換前の文字に戻す');
    await press('Markdown として貼り付け');
    expect((await publishedPaste()).links).toHaveLength(1);
  },
);

it('コードの囲みを含む表も、見本のリンクを作らない', async () => {
  await pasteTable('見本\t例\n```\t\n見本\t[[製造用語]]', '<table>');
  await press('コードにする');
  expect((await publishedPaste()).links).toEqual([]);
});

it.each([
  ['前', ''],
  ['前', '\n'],
  ['  ', '\n\n'],
])('公開後のコピーで字下げや改行を保つ（手前 %j、末尾 %j）', async (prefix, ending) => {
  const text = '  ' + examples + ending;
  await pasteTable(text, exampleTable, prefix);
  await press('コードにする');
  const { doc } = await publishedPaste();
  const writeText = vi.fn().mockResolvedValue(undefined);
  await act(async () =>
    root.render(
      <WithMessages>
        <BodyCopy />
      </WithMessages>,
    ),
  );
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const article = document.createElement('article');
  article.className = 'note-body';
  article.append(...doc.body.childNodes);
  container.append(article);
  await act(async () => article.querySelector<HTMLButtonElement>('.code-copy')?.click());
  expect(writeText).toHaveBeenCalledWith(text);
});

function expectRestoreHint(hint: string) {
  expect(document.querySelector('.cm-table-offer')?.textContent).toContain(hint);
  expect(
    [...document.querySelectorAll('[role="status"]')].some((el) => el.textContent.includes(hint)),
  ).toBe(true);
}

it('書式付きの文章を戻す前には見出しや太字が消えると知らせる', async () => {
  // 書式付きの貼り付けを読み込み済みの画面で確かめる。
  const convert = vi
    .spyOn(richPaste, 'toRichText')
    .mockImplementationOnce((html, text) => richMarkdown(html, text, window.location.origin));
  try {
    await pasteTable('題\n説明', '<table><tr><td><h2>題</h2><p><b>説明</b></p></td></tr></table>');
    expect(editorView().state.doc.toString()).toContain('## 題');
    expectRestoreHint('戻すと見出しや太字などの書式が消えます');
    await press('変換前の文字に戻す');
    expect(editorView().state.doc.toString()).toBe('前題\n説明後');
  } finally {
    convert.mockRestore();
  }
});
