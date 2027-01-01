// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { editorBody } from '../../lib/editor-body';
import { undescribedImages } from '../../lib/undescribed-images';
import { MarkdownEditor, type MarkdownEditorHandle } from './markdown-editor';

const photos = ['甲', '乙'] as const;
type Photo = (typeof photos)[number];
/** 1 行に 1 枚。説明はファイル名のまま */
const line = (photo: Photo) =>
  `![${photo}](/files/01a6b7c2-3456-4789-8abc-0123456789a${photos.indexOf(photo)}/${photo}.jpg)`;

/** 甲と乙を 3 枚まで並べた本文。同じ写真を 2 か所に貼ることもある */
const notes = [1, 2, 3].flatMap((length) =>
  Array.from({ length: 2 ** length }, (_, bits) =>
    Array.from({ length }, (_, i): Photo => (bits & (1 << i) ? '乙' : '甲')),
  ),
);
const changes = ['変えない', '前に 1 行足す', 'その行を消す'] as const;
const histories = notes.flatMap((note) =>
  note.flatMap((_, pick) => changes.map((change) => ({ note, pick, change }))),
);

oracleProperty({
  id: 'describe-in-editor',
  owns: ['app/notes/markdown-editor.tsx#MarkdownEditor'],
  law: {
    statement:
      '公開の確認で選んだ画像の説明を、本文で選ぶ。確認を開いている間に本文が変わり、同じ場所に同じ写真がなければ、同じ写真の最初の 1 枚を選ぶ。その写真がもうなければカーソルを動かさない。どの場合も本文の欄を返す',
    authority: 'MarkdownEditorHandle の selectDescription の注釈',
    limits: '写真は 2 種類を 3 枚まで。本文の変え方は、前に足すか、その行を消すかの 2 つ。',
  },
  histories,
  label: ({ note, pick, change }) => `${note.join('')}・${pick + 1} 枚目・${change}`,
  model: ({ note, pick, change }) => {
    const photo = note[pick] as Photo;
    if (change === '変えない') return { 欄: true, 行: pick + 1, 選んだ字: photo };
    if (change === '前に 1 行足す')
      return { 欄: true, 行: note.indexOf(photo) + 2, 選んだ字: photo };
    const left = note.filter((_, i) => i !== pick);
    // 消した所に同じ写真が詰まっていれば、それを選ぶ
    const at = left[pick] === photo ? pick : left.indexOf(photo);
    return at < 0 ? { 欄: true, 行: 1, 選んだ字: '' } : { 欄: true, 行: at + 1, 選んだ字: photo };
  },
  driver: async ({ note, pick, change }, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const body = editorBody();
    const ref = createRef<MarkdownEditorHandle>();
    const doc = note.map(line).join('\n');
    try {
      await act(async () =>
        root.render(
          <WithMessages>
            <MarkdownEditor
              writer="u"
              fileMaxMib={50}
              initialDoc={doc}
              body={body}
              mode="source"
              readOnly={false}
              onChange={() => {}}
              onUploadsChange={() => {}}
              ref={ref}
            />
          </WithMessages>,
        ),
      );
      const picked = undescribedImages(doc)[pick];
      const view = body.view;
      if (picked === undefined || view === null) throw new Error('画像か本文の欄がない');
      await act(async () => {
        const { from, to } = view.state.doc.line(pick + 1);
        if (change === '前に 1 行足す') view.dispatch({ changes: { from: 0, insert: '手順\n' } });
        if (change === 'その行を消す')
          view.dispatch({ changes: { from, to: Math.min(to + 1, view.state.doc.length) } });
      });
      view.dispatch({ selection: { anchor: 0 } });
      const field = ref.current?.selectDescription(picked);
      const { main } = view.state.selection;
      observe('選んだ所', {
        欄: field === view.contentDOM,
        行: view.state.doc.lineAt(main.from).number,
        選んだ字: view.state.sliceDoc(main.from, main.to),
      });
    } catch (error) {
      observe('選んだ所', String(error));
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  },
  check: (_, trace, expected) => differs('選んだ所', '選ぶ画像', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '同じ写真が 2 か所にあると、選んだほうでなく最初のほうへ移る',
      history: { enumerated: '甲甲・2 枚目・変えない' },
      law: '選ぶ画像',
      corrupt: () => [{ checkpoint: '選んだ所', value: { 欄: true, 行: 1, 選んだ字: '甲' } }],
    },
  ],
});
