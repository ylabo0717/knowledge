// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { EditorView } from 'codemirror';
import { act, type RefObject, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import type { NoteDraft } from '../../lib/api';
import { saveEditPosition } from '../../lib/edit-position';
import { type EditorBody, editorBody } from '../../lib/editor-body';
import { note } from '../../lib/testing/autosave-scenario';
import { useEditPosition, useWriteAtEnd } from './edit-position';
import { EndButton } from './end-button';

const VERSION = 3;
/** 開いた URL に付いていた、移る先 */
const links = {
  なし: '',
  末尾: '#end',
  タスク: `#task-${VERSION}-2`,
  古いタスク: `#task-${VERSION - 1}-2`,
  似た文字: '#ending',
} as const;
const bodies = ['', '一', '一\n- [ ] 二\n三\n'];
/** 前にこの端末で離れたときの本文。離れた位置は 1 文字目のあと */
const lefts = ['なし', '同じ本文', '違う本文'] as const;

/** 書く画面のうち、本文の欄と編集位置だけ。見つけたエディターを body に入れる */
function Page({ draft, body }: { draft: NoteDraft; body: EditorBody }) {
  const area = useRef<HTMLDivElement>(null);
  return (
    <div ref={area}>
      <Body doc={draft.markdown} body={body} />
      <Position draft={draft} area={area} />
      <EndButton body={body} />
    </div>
  );
}
function Body({ doc, body }: { doc: string; body: EditorBody }) {
  const parent = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const view = new EditorView({ doc, parent: parent.current as HTMLElement });
    body.view = view;
    return () => view.destroy();
  }, [doc, body]);
  return <div ref={parent} />;
}
function Position({ draft, area }: { draft: NoteDraft; area: RefObject<HTMLDivElement | null> }) {
  const stale = useEditPosition('u', { note: draft, saved: draft }, area);
  useWriteAtEnd(draft.id, area);
  return stale && <p role="alert">古い行</p>;
}

oracleProperty({
  id: 'write-at-end',
  owns: [
    'app/notes/edit-position.ts#useEditPosition',
    'app/notes/edit-position.ts#useWriteAtEnd',
    'app/notes/end-button.tsx#EndButton',
  ],
  law: {
    statement:
      '「末尾へ移動」と、記事の下の「編集する」のリンクは、本文を変えずにカーソルを末尾に置く。リンクは前に離れた位置より優先し、1 回だけ働く。末尾を指さないリンクの働きは変えない',
    authority: '長いノートの一番下へ一発で移って書き足せるようにする依頼',
    limits:
      'リンク 5 通り、本文 3 通り、前に離れた位置 3 通り、ボタンを押すかどうか。どこまでスクロールするかは jsdom では測れないので、E2E で確かめる',
  },
  histories: (Object.keys(links) as (keyof typeof links)[]).flatMap((link) =>
    bodies.flatMap((markdown) =>
      lefts.flatMap((left) => [false, true].map((pressed) => ({ link, markdown, left, pressed }))),
    ),
  ),
  label: ({ link, markdown, left, pressed }) =>
    `リンク${link}・本文${markdown.length}文字・離れた位置${left}・ボタン${pressed}`,
  model: ({ link, markdown, left, pressed }) => {
    const end = markdown.length;
    const secondLine = markdown.split('\n')[1];
    const task = link === 'タスク' && secondLine !== undefined;
    const restored = left === '同じ本文' && end > 0;
    // 置き直さなければ null（先頭のまま、フォーカスも入らない）
    const opened = link === '末尾' ? end : task ? 2 + secondLine.length : restored ? 1 : null;
    const last = pressed ? end : opened;
    const caret = (at: number | null) => ({ カーソル: at ?? 0, 書ける: at !== null });
    return {
      開いたとき: caret(opened),
      古い行の知らせ: link === '古いタスク' || (link === 'タスク' && !task),
      // 似た文字はこの画面のリンクではないので、触らない
      残った印: link === '似た文字' ? links.似た文字 : '',
      押したあと: caret(last),
      本文: markdown,
      開き直したとき: last ?? 0,
    };
  },
  driver: async ({ link, markdown, left, pressed }, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('scrollBy', () => {});
    // jsdom にはない
    Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
    Element.prototype.checkVisibility ??= () => false;
    window.localStorage.clear();
    const draft = { ...note(VERSION, markdown), id: 'n' };
    if (left !== 'なし')
      saveEditPosition(
        window.localStorage,
        'u',
        'n',
        left === '同じ本文' ? markdown : `${markdown}前`,
        { anchor: 1, head: 1, top: 0 },
      );
    const body = editorBody();
    const state = () => {
      const view = body.view as EditorView;
      const { anchor, head } = view.state.selection.main;
      return {
        カーソル: anchor === head ? head : `${anchor}〜${head}`,
        書ける: document.activeElement === view.contentDOM,
      };
    };
    const open = async () => {
      const host = document.body.appendChild(document.createElement('div'));
      const root = createRoot(host);
      await act(async () =>
        root.render(
          <WithMessages>
            <Page draft={draft} body={body} />
          </WithMessages>,
        ),
      );
      return {
        host,
        close: async () => {
          await act(async () => root.unmount());
          host.remove();
        },
      };
    };
    try {
      window.history.replaceState(null, '', `/notes/n/edit${links[link]}`);
      const first = await open();
      const 開いたとき = state();
      const 古い行の知らせ = first.host.querySelector('[role=alert]') !== null;
      const 残った印 = window.location.hash;
      if (pressed) await act(async () => first.host.querySelector<HTMLElement>('button')?.click());
      const 押したあと = state();
      const 本文 = body.view?.state.doc.toString();
      await first.close();
      const again = await open();
      const 開き直したとき = state().カーソル;
      await again.close();
      observe('書く位置', {
        開いたとき,
        古い行の知らせ,
        残った印,
        押したあと,
        本文,
        開き直したとき,
      });
    } catch (error) {
      observe('書く位置', { 例外: String(error) });
    } finally {
      window.history.replaceState(null, '', '/');
      vi.unstubAllGlobals();
    }
  },
  check: (_, trace, expected) =>
    differs('書く位置', '末尾から書ける', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'リンクで開いても前に離れた位置に戻る',
      history: { enumerated: 'リンク末尾・本文12文字・離れた位置同じ本文・ボタンfalse' },
      law: '末尾から書ける',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: { ...(o.value as object), 開いたとき: { カーソル: 1, 書ける: true } },
        })),
    },
  ],
});
