// @vitest-environment jsdom

import { history, undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { AppendComment } from './append-comment';

const list = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({ browserApi: { comments: { list } } }));

const reply = {
  id: 'r',
  author: { handle: 'sato', displayName: '佐藤', disabled: false },
  body: '現場での通称は**水色ボタン**です',
  deleted: false,
};
const comments = [{ id: 'c', deleted: true, replies: [reply] }];
let view: EditorView;
let root: Root;
const dialog = () => document.querySelector('[role=dialog]');
const press = (label: string) =>
  act(async () =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === label)?.click(),
  );

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  list.mockReset().mockResolvedValue({ comments });
  view = new EditorView({ doc: '元の本文', extensions: history() });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <WithMessages>
        <AppendComment noteId="n" writer="u" body={{ view }} />
      </WithMessages>,
    ),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  view.destroy();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('削除した親を除き返信の Markdown を見せる。追加は直前の入力を残して一度で取り消せる', async () => {
  expect(list).not.toHaveBeenCalled();
  view.dispatch({ changes: { from: 4, insert: '。' }, userEvent: 'input.type' });
  await press('コメントから追記');
  expect(list).toHaveBeenCalledWith(
    { id: 'n' },
    expect.objectContaining({ context: { writer: 'u' } }),
  );
  expect(dialog()?.textContent).toContain(reply.body);
  expect(dialog()?.textContent).toContain('佐藤');
  expect(view.state.doc.toString()).toBe('元の本文。');
  await press('本文の末尾に追加');
  expect(dialog()).toBeNull();
  expect(view.state.doc.toString()).toBe('元の本文。\n\n現場での通称は**水色ボタン**です');
  undo(view);
  expect(view.state.doc.toString()).toBe('元の本文。');
});

it('続きのページのコメントも見せ、選んで追加できる', async () => {
  const later = { ...reply, id: 'r2', body: '続きのページの返信' };
  list.mockImplementation(async ({ cursor }: { cursor?: string }) =>
    cursor === 'next'
      ? { comments: [{ id: 'c2', deleted: true, replies: [later] }], nextCursor: null }
      : { comments: [], nextCursor: 'next' },
  );
  await press('コメントから追記');
  expect(dialog()?.textContent).toContain(later.body);
  await press('本文の末尾に追加');
  expect(view.state.doc.toString()).toBe('元の本文\n\n続きのページの返信');
});

it('開いてから消えたコメントは追加せず、一覧から外す', async () => {
  await press('コメントから追記');
  list.mockResolvedValue({ comments: [] });
  await press('本文の末尾に追加');
  expect(dialog()?.textContent).toContain('まだコメントはありません。');
  expect(dialog()?.textContent).not.toContain(reply.body);
  expect(view.state.doc.toString()).toBe('元の本文');
});

it('開き直して読めなければ前の候補を残さない', async () => {
  await press('コメントから追記');
  await press('閉じる');
  list.mockRejectedValue(new Error());
  await press('コメントから追記');
  expect(dialog()?.textContent).toContain('コメントを読み込めませんでした。');
  expect(dialog()?.textContent).not.toContain(reply.body);
});

it('変更後の内容を見て選び直せる。改行は本文と同じにする', async () => {
  await press('コメントから追記');
  list.mockResolvedValue({ comments: [{ ...reply, replies: [], body: '変更後\r\n次の行' }] });
  await press('本文の末尾に追加');
  expect(dialog()?.textContent).toContain('変更後');
  expect(view.state.doc.toString()).toBe('元の本文');
  await press('本文の末尾に追加');
  expect(view.state.doc.toString()).toBe('元の本文\n\n変更後\n次の行');
});

it('確認中に閉じれば、あとから応答が届いても追記しない', async () => {
  await press('コメントから追記');
  let finish = () => {};
  list.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve({ comments });
    }),
  );
  await press('本文の末尾に追加');
  await press('閉じる');
  await act(async () => finish());
  expect(view.state.doc.toString()).toBe('元の本文');
});

it('添付を含むコメントは追加できず、添付のない返信だけを選べる', async () => {
  list.mockResolvedValue({
    comments: [
      {
        ...reply,
        id: 'image',
        body: '![図](/files/12345678-1234-1234-1234-123456789abc/chart.png)',
        replies: [reply],
      },
    ],
  });
  await press('コメントから追記');
  expect(dialog()?.textContent).toContain('添付ファイルを含むコメントは追加できません。');
  await press('本文の末尾に追加');
  expect(view.state.doc.toString()).toBe(`元の本文\n\n${reply.body}`);
});
