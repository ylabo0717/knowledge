// @vitest-environment jsdom

import { startCompletion } from '@codemirror/autocomplete';
import { EditorView } from '@codemirror/view';
import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import { failImageUpload, startImageUploads } from '../../../lib/pending-images';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
const comments = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
  list: vi.fn(),
  like: vi.fn(),
  unlike: vi.fn(),
}));
const { create } = comments;
const read = vi.hoisted(() => vi.fn());
const users = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('../../../lib/api', () => ({ browserApi: { comments, notifications: { read }, users } }));

import type { CommentThread, NoteComment } from '../../../lib/api';
import { commentAnchor } from '../../../lib/note-sections';
import { asksBeforeUnload } from '../../../lib/testing/asks-before-unload';
import { until } from '../../../lib/testing/until';
import { leaveUnasked } from '../../../lib/unsaved-mark';
import { Comments } from './comments';
import { CLOCK_AHEAD_MS, DELIVERED_MS, SEEN_MS } from './seen-comments';

const mine: CommentThread = {
  id: 'c-1',
  deleted: false,
  parentId: null,
  author: { id: 'u-1', handle: 'sato', displayName: '佐藤', disabled: false },
  authorType: 'human',
  body: '先に書いた',
  html: '<p>先に書いた</p>',
  quote: null,
  createdAt: '2026-12-23T10:00:00+09:00',
  editedAt: null,
  version: 0,
  likes: { count: 0, liked: false },
  permissions: { edit: true },
  replies: [],
};
const CLOSED = 'このノートではコメントと修正提案を受け付けていません。';

let root: Root;
/** 見えたかを見張っている要素と、見えた・隠れたことを伝える関数 */
const watched = new Map<Element, (...visible: boolean[]) => void>();
/** ID のコメントの、名前と日時の行が見えた（隠れた） */
const scroll = (ids: string[], ...visible: boolean[]) => {
  for (const id of ids) {
    const time = document.getElementById(commentAnchor(id))?.querySelector('time');
    if (time) watched.get(time)?.(...visible);
  }
};
const text = () => document.body.textContent;
const buttons = () => [...document.querySelectorAll('button')].map((b) => b.textContent);
const press = (name: string) =>
  act(async () =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === name)?.click(),
  );
const forms = () => document.querySelectorAll('.comment-form').length;
/** 名前が label の書く欄。なければ null */
const editor = (label: string) => {
  const element = document.querySelector<HTMLElement>(`.cm-content[aria-label="${label}"]`);
  return element && EditorView.findFromDOM(element);
};
const written = (label: string) => editor(label)?.state.doc.toString();
const write = (label: string, body: string) =>
  act(async () => {
    const view = editor(label);
    view?.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: body } });
  });
const alerts = () => [...document.querySelectorAll('[role=alert]')].map((e) => e.textContent);
const show = (
  threads: CommentThread[] | null,
  acceptsComments: boolean,
  userId: string | null = 'u-1',
) =>
  act(async () =>
    root.render(
      <WithMessages>
        <Comments
          noteId="n-1"
          initial={threads}
          acceptsComments={acceptsComments}
          writer={userId === null ? null : { userId, editorMode: 'source', fileMaxMib: 100 }}
          withoutWriter="コメントを読み込めませんでした"
        />
      </WithMessages>,
    ),
  );

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      // 書く欄も同じ仕組みで見張るので、やめるときは自分の分だけを消す
      private readonly targets: Element[] = [];
      constructor(private readonly seen: (entries: object[]) => void) {}
      observe(target: Element) {
        this.targets.push(target);
        watched.set(target, (...visible) =>
          this.seen(visible.map((isIntersecting) => ({ target, isIntersecting }))),
        );
      }
      disconnect() {
        for (const target of this.targets) watched.delete(target);
      }
    },
  );
  read.mockReset().mockResolvedValue({ unseen: 0, unread: 0, followed: false });
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  for (const call of Object.values(comments)) call.mockReset();
  // 書けたら、送った内容を返す
  comments.update.mockImplementation(async ({ body }: { body: string }) => ({ ...mine, body }));
  comments.list.mockResolvedValue({ comments: [mine] });
  // jsdom は文字の位置を測れない
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('見たコメントの通知', () => {
  const by = (id: string, userId: string) => ({
    ...mine,
    id,
    author: { ...mine.author, id: userId },
    replies: [],
  });
  const ids = ['c-2', 'c-3', 'c-4', 'c-5'];
  const threads: CommentThread[] = [
    { ...by('c-2', 'u-2'), replies: [by('c-3', 'u-3')] },
    { id: 'c-0', deleted: true, createdAt: mine.createdAt, replies: [by('c-4', 'u-1')] },
    by('c-5', 'u-2'),
  ];
  beforeEach(() =>
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] }),
  );
  afterEach(() => vi.useRealTimers());
  const wait = (ms: number) => act(async () => vi.advanceTimersByTime(ms));

  it('見え続けた、ほかの人のコメントと返信だけを既読にする。通り過ぎたものと、自分のものは送らない', async () => {
    await show(threads, true);
    scroll(ids, true);
    await wait(SEEN_MS - 1);
    scroll(['c-5'], false);
    expect(read).not.toHaveBeenCalled();
    await wait(1);
    const sent = read.mock.calls.flatMap(([{ commentIds }]) => commentIds);
    expect(sent.toSorted()).toEqual(['c-2', 'c-3']);
  });

  it('一覧を読み直しても、既読にしたものは送り直さない', async () => {
    await show(threads, true);
    scroll(['c-2'], true);
    await wait(SEEN_MS);
    await show([...threads, by('c-6', 'u-2')], true);
    scroll(['c-2', 'c-6'], true);
    await wait(SEEN_MS);
    expect(read.mock.calls.map(([sent]) => sent)).toEqual([
      { commentIds: ['c-2'] },
      { commentIds: ['c-6'] },
    ]);
  });

  it('見えてすぐ隠れたことが 1 度に届いたら、見たことにしない', async () => {
    await show(threads, true);
    scroll(['c-2'], true, false);
    await wait(SEEN_MS);
    expect(read).not.toHaveBeenCalled();
  });

  it('直したコメントを見たら、もう一度既読にする（直して呼んだ人には、新しい通知が付く）', async () => {
    await show(threads, true);
    scroll(['c-5'], true);
    await wait(SEEN_MS);
    await show([{ ...by('c-5', 'u-2'), version: 1 }], true);
    scroll(['c-5'], true);
    await wait(SEEN_MS);
    expect(read.mock.calls.map(([sent]) => sent)).toEqual([
      { commentIds: ['c-5'] },
      { commentIds: ['c-5'] },
    ]);
  });

  it.each([
    ['合っている', 0],
    ['遅れている', -3_600_000],
    ['進んでいる', CLOCK_AHEAD_MS - SEEN_MS - 1],
  ])(
    '書かれたばかりなら、通知ができるころまで待ってから既読にする。端末の時計が%sときも、待つ長さは同じ',
    async (_, ahead) => {
      vi.setSystemTime(Date.parse(mine.createdAt) + ahead);
      await show([by('c-5', 'u-2')], true);
      scroll(['c-5'], true);
      await wait(SEEN_MS + DELIVERED_MS - 1);
      expect(read).not.toHaveBeenCalled();
      await wait(1);
      expect(read).toHaveBeenCalledTimes(1);
    },
  );

  it('画面を開いた人のものとして送る（別のタブで、ほかの人がログインし直していることがある）', async () => {
    await show(threads, true);
    scroll(['c-2'], true);
    await wait(SEEN_MS);
    expect(read).toHaveBeenCalledWith({ commentIds: ['c-2'] }, { context: { writer: 'u-1' } });
  });
});

it('削除の確認中に一覧が更新されたら、新しい版に古い確認を引き継がない', async () => {
  await show([mine], true);
  await press('削除');
  expect(buttons()).toContain('削除する');
  await show([{ ...mine, version: 1 }], true);
  expect(buttons()).not.toContain('削除する');
  expect(comments.delete).not.toHaveBeenCalled();
});

it('削除を確かめたときと版が違うときは最新の本文を表示し、確かめ直してから消す', async () => {
  const next = { ...mine, version: 1, body: '新しい内容', html: '<p>新しい内容</p>' };
  comments.delete.mockRejectedValueOnce(new ORPCError('CONFLICT', { status: 409, defined: true }));
  comments.list.mockResolvedValueOnce({ comments: [next] });
  await show([mine], true);
  await press('削除');
  await press('削除する');
  expect(alerts()).toContainEqual(expect.stringContaining('削除していません'));
  expect(text()).toContain('新しい内容');
  expect(comments.delete).toHaveBeenCalledTimes(1);
  expect(comments.delete).toHaveBeenCalledWith({
    params: { id: mine.id },
    headers: { 'if-match': '"0"' },
  });
  comments.list.mockResolvedValueOnce({ comments: [] });
  await press('削除');
  await press('削除する');
  expect(comments.delete).toHaveBeenLastCalledWith({
    params: { id: mine.id },
    headers: { 'if-match': '"1"' },
  });
  expect(text()).not.toContain('新しい内容');
});
it('受け付けないノートでは、書く欄と「返信」の代わりにそのことを出し、すでにあるコメントは編集・削除できる', async () => {
  await show([mine], false);
  expect(text()).toContain(CLOSED);
  expect(text()).toContain('先に書いた');
  expect(forms()).toBe(0);
  expect(buttons()).toEqual(['いいね 0', 'リンクをコピー', '編集', '削除']);
  await press('編集');
  expect(forms()).toBe(1);
});

it('受け付けないノートにコメントがなければ、受け付けていないことだけを出す', async () => {
  await show([], false);
  expect(text()).toBe(CLOSED);
});

it('受け付けるノートでは、書く欄と「返信」を出す', async () => {
  await show([mine], true);
  expect(text()).not.toContain(CLOSED);
  expect(forms()).toBe(1);
  expect(buttons()).toContain('返信');
});

it('書く欄は、空のとき「コメントを書く」と案内し、「見出し」のメニューを出さない', async () => {
  await show([], true);
  expect(document.querySelector('.cm-placeholder')?.textContent).toBe('コメントを書く');
  expect(buttons()).toContain('プレビュー');
  expect(buttons()).not.toContain('見出し');
});

it('開いている書く欄と返信の欄は、受け付けなくすると消える。また受け付けると書く欄だけが戻る', async () => {
  await show([mine], true);
  await press('返信');
  expect(forms()).toBe(2);
  await show([mine], false);
  expect(forms()).toBe(0);
  await show([mine], true);
  expect(forms()).toBe(1);
});

it('読み込み直す前に、送信済みのコメント以外に書きかけの返信があれば確かめ、キャンセルしたら確かめない', async () => {
  accepted();
  await show([mine], true);
  expect(asksBeforeUnload()).toBe(false);
  await write('コメント', '記入途中の連絡 203号室');
  expect(asksBeforeUnload()).toBe(true);
  await press('返信');
  await write('返信', '書きかけの返信');
  await press('コメントする');
  expect(written('コメント')).toBe('');
  expect(asksBeforeUnload()).toBe(true);
  await press('キャンセル');
  await press('返信');
  expect(written('返信')).toBe('');
  expect(asksBeforeUnload()).toBe(false);
});

it('編集を開いただけでは読み込み直す前に確かめず、本文を変えてから元に戻すまで確かめる', async () => {
  await show([mine], true);
  await press('編集');
  expect(asksBeforeUnload()).toBe(false);
  await write('コメントを編集', '修正中');
  expect(asksBeforeUnload()).toBe(true);
  await write('コメントを編集', mine.body);
  expect(asksBeforeUnload()).toBe(false);
});

it('開いたあとに受け付けなくなったノートに送ると、原稿を残して、受け付けていないことを知らせる', async () => {
  create.mockRejectedValue(
    new ORPCError('COMMENTS_CLOSED', { status: 403, defined: true, message: CLOSED }),
  );
  await show([], true);
  await write('コメント', '書きかけ');
  await press('コメントする');
  expect(create).toHaveBeenCalledTimes(1);
  expect(alerts()).toEqual([CLOSED]);
  expect(written('コメント')).toBe('書きかけ');
  expect(asksBeforeUnload()).toBe(true);
});

it('書きかけのある欄は、受け付けなくしても残す。何も書いていない欄だけを消す', async () => {
  await show([mine], true);
  await press('返信');
  await write('返信', '書きかけの返信');
  await show([mine], false);
  expect(forms()).toBe(1);
  expect(written('返信')).toBe('書きかけの返信');
  await show([mine], true);
  await write('コメント', '書きかけ');
  await show([mine], false);
  expect([written('コメント'), written('返信')]).toEqual(['書きかけ', '書きかけの返信']);
  expect(text()).toContain(CLOSED);
});

describe('書いている間に、ほかの画面でコメントが変わる', () => {
  const reply: NoteComment = { ...mine, id: 'c-2', parentId: mine.id, body: '前の返信' };
  /** 下の欄からコメントを書き、一覧を latest に読み直させる */
  const postAnother = async (latest: CommentThread[]) => {
    create.mockImplementation(async ({ body }) => ({ ...mine, ...body, id: 'c-9' }));
    comments.list.mockResolvedValue({ comments: latest });
    await write('コメント', '別のコメント');
    await press('コメントする');
    expect(comments.list).toHaveBeenCalled();
  };

  it('返信を書いている間に返信先が削除されても、別のコメントを書いたあとに書きかけの返信が残り、送れないわけが分かる', async () => {
    await show([mine], true);
    await press('返信');
    await write('返信', '書きかけの返信');
    await postAnother([]);
    expect(text()).toContain('このコメントは削除されました');
    expect(text()).not.toContain('先に書いた');
    expect(written('返信')).toBe('書きかけの返信');

    create.mockRejectedValue(
      new ORPCError('INVALID_PARENT', { status: 422, defined: true, message: '' }),
    );
    await press('返信する');
    expect(alerts()[0]).toMatch(/^返信先のコメントが見つかりません。/);
    expect(written('返信')).toBe('書きかけの返信');
    // やめれば、削除した印も消える
    await press('キャンセル');
    expect(text()).not.toContain('このコメントは削除されました');
  });

  it.each([
    ['コメント', { ...mine }],
    ['返信', { ...mine, replies: [reply] }],
  ])(
    '編集している%sが削除されても、別のコメントを書いたあとに書きかけが残る',
    async (_, thread) => {
      await show([thread], true);
      const edits = [...document.querySelectorAll('button')].filter(
        (b) => b.textContent === '編集',
      );
      await act(async () => edits.at(-1)?.click());
      await write('コメントを編集', '書きかけの編集');
      await postAnother([]);
      expect(written('コメントを編集')).toBe('書きかけの編集');
      await press('キャンセル');
      expect(forms()).toBe(1);
      expect(document.querySelectorAll('article')).toHaveLength(0);
    },
  );

  it('編集している間にほかの画面が書き直していれば、保存せずに最新の内容を見せ、もう一度押すと上書きする', async () => {
    const other = {
      ...mine,
      body: 'ほかの画面の **編集**',
      html: '<p>ほかの画面の編集</p>',
      version: 1,
      editedAt: '2026-12-23T11:00:00.000Z',
    };
    await show([mine], true);
    await press('編集');
    await write('コメントを編集', 'この画面の編集');
    comments.update.mockRejectedValueOnce(
      new ORPCError('CONFLICT', { status: 409, defined: true, data: { current: other } }),
    );
    comments.list.mockResolvedValue({ comments: [other] });
    await press('保存する');
    expect(comments.update).toHaveBeenLastCalledWith({
      id: mine.id,
      body: 'この画面の編集',
      baseVersion: 0,
    });
    expect(written('コメントを編集')).toBe('この画面の編集');
    expect(alerts()).toEqual([expect.stringContaining('ほかの画面で編集されていたため')]);
    // 書き足せるよう、Markdown の原文を見せる
    expect(text()).toContain('ほかの画面の **編集**');

    const saved = { ...mine, body: 'この画面の編集', html: '<p>この画面の編集</p>' };
    comments.update.mockResolvedValue(saved);
    comments.list.mockResolvedValue({ comments: [saved] });
    await press('保存する');
    expect(comments.update).toHaveBeenLastCalledWith({
      id: mine.id,
      body: 'この画面の編集',
      baseVersion: other.version,
    });
    expect(forms()).toBe(1);
    expect(document.querySelector('article')?.textContent).toContain('この画面の編集');
  });

  it('食い違ったあとに編集をやめると、最新の内容が出る', async () => {
    const other = {
      ...mine,
      body: 'ほか',
      html: '<p>ほかの画面の編集</p>',
      editedAt: mine.createdAt,
    };
    await show([mine], true);
    await press('編集');
    await write('コメントを編集', 'この画面の編集');
    comments.update.mockRejectedValue(
      new ORPCError('CONFLICT', { status: 409, defined: true, data: { current: other } }),
    );
    comments.list.mockResolvedValue({ comments: [other] });
    await press('保存する');
    await press('キャンセル');
    expect(document.querySelector('article')?.textContent).toContain('ほかの画面の編集');
  });
});

it.each(['手順', ''])(
  '「%s」と書いた欄で添付を待つ間は、送っている途中と送れなかったときでわけを分けて出す',
  async (body) => {
    const uploading = '添付のアップロードが終わるまで送信できません';
    const failed = 'アップロードできなかった添付があります。再試行するか、取り消してください。';
    await show([], true);
    const view = EditorView.findFromDOM(document.querySelector('.cm-editor') ?? document.body);
    if (!view) throw new Error('書く欄がない');
    await act(async () => {
      view.dispatch({ changes: { from: 0, insert: body } });
      view.dispatch(startImageUploads(['a', 'b'], body.length, body.length, 'input'));
    });
    expect(text()).toContain(uploading);
    expect(text()).not.toContain(failed);
    // 1 件でも送れなければ、待っても送信できるようにはならない
    for (const key of ['b', 'a']) {
      await act(async () =>
        view.dispatch(failImageUpload(view.state, key, '形式が違います') ?? {}),
      );
      expect(text()).toContain(failed);
      expect(text()).not.toContain(uploading);
    }
  },
);

it('Ctrl+Enter で送り、空のあいだは送らず空の行も入れない', async () => {
  create.mockRejectedValue(new Error('offline'));
  await show([], true);
  const element = document.querySelector<HTMLElement>('.cm-editor');
  const editor = element && EditorView.findFromDOM(element);
  if (!editor) throw new Error('書く欄がない');
  const ctrlEnter = () =>
    act(async () => {
      editor.contentDOM.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          keyCode: 13,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  await ctrlEnter();
  expect(create).not.toHaveBeenCalled();
  expect(editor.state.doc.toString()).toBe('');
  await act(async () => editor.dispatch({ changes: { from: 0, insert: 'わかりやすい' } }));
  await ctrlEnter();
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0]?.[0]).toMatchObject({ body: { body: 'わかりやすい' } });
  expect(create.mock.calls[0]?.[1]).toEqual({ context: { writer: 'u-1' } });
});

it('別の人がログインして描き直したら、前の人の書きかけを残さず、いまの人として投稿する', async () => {
  const editor = () => {
    const view = EditorView.findFromDOM(
      document.querySelector<HTMLElement>('.cm-editor') as HTMLElement,
    );
    if (!view) throw new Error('書く欄がない');
    return view;
  };
  await show([], true);
  await act(async () => editor().dispatch({ changes: { from: 0, insert: '前の人の書きかけ' } }));
  expect(asksBeforeUnload()).toBe(true);
  leaveUnasked();
  expect(asksBeforeUnload()).toBe(false);
  await show([], true, 'u-2');
  expect(editor().state.doc.toString()).toBe('');
  expect(asksBeforeUnload()).toBe(false);
  await act(async () => editor().dispatch({ changes: { from: 0, insert: 'いまの人' } }));
  await press('コメントする');
  expect(create.mock.calls[0]?.[1]).toEqual({ context: { writer: 'u-2' } });
});

it('ページを読み直したときに一覧か読む人を取れなくても、書きかけのコメントを残す', async () => {
  await show([mine], true);
  await write('コメント', '書きかけ');
  await show(null, true);
  expect(written('コメント')).toBe('書きかけ');
  expect(text()).toContain('先に書いた');
  expect(alerts()).toHaveLength(1);
  await show([mine], true, null);
  expect(written('コメント')).toBe('書きかけ');
  expect(alerts()).toEqual([]);
});

it('読む人を一度も取れていなければ、書く欄の代わりに読み込めなかったことを出す', async () => {
  await show([mine], true, null);
  expect(text()).toBe('コメントを読み込めませんでした');
});

it('書く欄では Ctrl+F を受けず、読んでいるページのブラウザーの検索に任せる', async () => {
  await show([mine], true);
  const key = new KeyboardEvent('keydown', {
    key: 'f',
    keyCode: 70,
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    document.querySelector('.comment-form .cm-content')?.dispatchEvent(key);
  });
  expect(document.querySelector('.comment-form .cm-content')).not.toBeNull();
  expect(key.defaultPrevented).toBe(false);
});

const focused = () => document.activeElement?.textContent;
const status = () => document.querySelector('[role=status]')?.textContent;
/** index 番目の書く欄に打つ */
const typeAt = (index: number, insert: string) => {
  const element = document.querySelectorAll<HTMLElement>('.cm-editor')[index];
  const editor = element && EditorView.findFromDOM(element);
  if (!editor) throw new Error('書く欄がない');
  return act(async () => {
    editor.focus();
    editor.dispatch({ changes: { from: 0, insert } });
  });
};
/** 送った内容のまま書けたことにする */
const accepted = () =>
  create.mockImplementation(async ({ body }: { body: object }) => ({ ...mine, ...body }));

it('編集と返信をやめたら、フォーカスを開いたボタンに戻す', async () => {
  await show([mine], true);
  for (const name of ['編集', '返信']) {
    await press(name);
    expect(document.activeElement?.closest('.cm-editor')).not.toBeNull();
    await press('キャンセル');
    expect(focused()).toBe(name);
  }
});

it('編集を保存したら「編集」に、返信を送ったら「返信」にフォーカスを戻し、済んだことを読み上げる', async () => {
  accepted();
  await show([mine], true);
  expect(status()).toBe('');
  await press('編集');
  await press('保存する');
  expect(comments.update).toHaveBeenCalledTimes(1);
  expect(focused()).toBe('編集');
  expect(status()).toBe('コメントを保存しました');

  await press('返信');
  await typeAt(0, '返す');
  await press('返信する');
  expect(create).toHaveBeenCalledTimes(1);
  expect(focused()).toBe('返信');
  expect(status()).toBe('コメントを投稿しました');
});

it('送っている間にほかの所へ移っていたら、送り終えてもフォーカスを奪わない', async () => {
  let answer = () => {};
  create.mockImplementation(
    ({ body }: { body: object }) =>
      new Promise((resolve) => {
        answer = () => resolve({ ...mine, ...body });
      }),
  );
  await show([mine], true);
  await press('返信');
  await typeAt(0, '返す');
  await press('返信する');
  await typeAt(1, '次のコメント');
  const elsewhere = document.activeElement;
  await act(async () => answer());
  expect(forms()).toBe(1);
  expect(document.activeElement).toBe(elsewhere);

  await press('コメントする');
  const edit = [...document.querySelectorAll('button')].find((b) => b.textContent === '編集');
  edit?.focus();
  await act(async () => answer());
  expect(written('コメント')).toBe('');
  expect(document.activeElement).toBe(edit);
});

it('書く欄から投稿したら、空にした欄にフォーカスを戻し、投稿したことを読み上げる', async () => {
  accepted();
  await show([], true);
  await typeAt(0, 'わかりやすい');
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        keyCode: 13,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(create).toHaveBeenCalledTimes(1);
  expect(status()).toBe('コメントを投稿しました');
  const editors = document.querySelectorAll('.cm-content');
  expect(editors[editors.length - 1]?.textContent).not.toContain('わかりやすい');
  expect(document.activeElement).toBe(editors[editors.length - 1]);
});

it('読み直せなかったときは、保存したあとなら保存できたことを添え、何も保存していなければ、最新を読み込めなかったことだけを知らせる', async () => {
  const failed = (saved: boolean) =>
    saved
      ? '保存しましたが、一覧を再読み込みできませんでした。'
      : '最新のコメントを読み込めませんでした。';
  comments.list.mockRejectedValue(new Error('offline'));
  await show([mine], true);
  await press('編集');
  await write('コメントを編集', 'この画面の編集');
  comments.update.mockRejectedValueOnce(
    new ORPCError('CONFLICT', { status: 409, defined: true, data: { current: mine } }),
  );
  await press('保存する');
  expect(alerts()).toContainEqual(expect.stringContaining(failed(false)));
  await press('保存する');
  expect(alerts()).toEqual([expect.stringContaining(failed(true))]);
  // 押し直しても読み直せなければ、保存できたことを出したままにする
  await press('再読み込み');
  expect(alerts()).toEqual([expect.stringContaining(failed(true))]);
  // ページを読み直して新しい一覧が届けば、知らせを消す
  await show([{ ...mine, body: 'この画面の編集', html: '<p>この画面の編集</p>' }], true);
  expect(alerts()).toEqual([]);
});

it('投稿の応答を待つ間に一覧が新しくなっても、投稿したあとに読み直せなければ、保存できたことを添える', async () => {
  let respond = () => {};
  create.mockImplementation(
    ({ body }: { body: { body: string } }) =>
      new Promise((resolve) => {
        respond = () => resolve({ ...mine, id: 'c-9', parentId: null, body: body.body });
      }),
  );
  await show([mine], true);
  await write('コメント', '新しいコメント');
  await press('コメントする');
  await press('編集');
  await write('コメントを編集', '直した');
  await press('保存する');
  expect(alerts()).toEqual([]);
  comments.list.mockRejectedValue(new Error('offline'));
  await act(async () => respond());
  expect(written('コメント')).toBe('');
  expect(alerts()).toEqual([
    expect.stringContaining('保存しましたが、一覧を再読み込みできませんでした。'),
  ]);
});

describe('コメントのいいね', () => {
  const theirs: CommentThread = {
    ...mine,
    id: 'c-2',
    author: { ...mine.author, id: 'u-2', displayName: '鈴木' },
    likes: { count: 2, liked: false },
    permissions: { edit: false },
    replies: [{ ...mine, id: 'c-3', parentId: 'c-2' }],
  };
  const likes = () => [...document.querySelectorAll<HTMLElement>('article button[aria-pressed]')];
  const shown = () => likes().map((b) => [b.textContent, b.getAttribute('aria-pressed')]);
  const pressLike = (index: number) => act(async () => likes()[index]?.click());

  it('コメントと返信ごとに出し、押すと API が返した数と状態になる。もう一度押すと取り消す', async () => {
    await show([theirs], true);
    expect(shown()).toEqual([
      ['いいね 2', 'false'],
      ['いいね 0', 'false'],
    ]);
    // 押すまでの間に、ほかの人も付けていた
    comments.like.mockResolvedValue({ count: 4, liked: true });
    await pressLike(0);
    expect(comments.like).toHaveBeenCalledWith({ id: 'c-2' });
    expect(shown()).toEqual([
      ['いいね 4', 'true'],
      ['いいね 0', 'false'],
    ]);
    comments.unlike.mockResolvedValue({ count: 3, liked: false });
    await pressLike(0);
    expect(comments.unlike).toHaveBeenCalledWith({ id: 'c-2' });
    expect(shown()[0]).toEqual(['いいね 3', 'false']);
  });

  it('応答を待つ間に続けて押しても、1 回しか送らない', async () => {
    let answer = () => {};
    comments.like.mockImplementation(
      () => new Promise((resolve) => (answer = () => resolve({ count: 3, liked: true }))),
    );
    await show([theirs], true);
    await pressLike(0);
    await pressLike(0);
    await act(async () => answer());
    expect(comments.like).toHaveBeenCalledTimes(1);
    expect(shown()[0]).toEqual(['いいね 3', 'true']);
  });

  it('できなければ状態を変えずにわけを出し、もう一度押せる', async () => {
    comments.like.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await show([theirs], true);
    await pressLike(0);
    expect(alerts()).toEqual([expect.stringContaining('いいねできませんでした')]);
    // わけは操作の並びの下に出し、「返信」などとの間に割り込ませない
    expect(likes()[0]?.parentElement?.querySelector('[role="alert"]')).toBeNull();
    expect(shown()[0]).toEqual(['いいね 2', 'false']);
    comments.like.mockResolvedValue({ count: 3, liked: true });
    await pressLike(0);
    expect(alerts()).toEqual([]);
    expect(shown()[0]).toEqual(['いいね 3', 'true']);
  });

  it('自分のコメントに付けてから、編集を開いてやめても、付けたまま', async () => {
    await show([mine], true);
    comments.like.mockResolvedValue({ count: 1, liked: true });
    await pressLike(0);
    await press('編集');
    expect(likes()).toEqual([]);
    await press('キャンセル');
    expect(shown()).toEqual([['いいね 1', 'true']]);
  });

  it('だれに届くかは、ほかの人のコメントにだけ添える。受け付けないノートでも押せる', async () => {
    await show([theirs], false);
    expect(likes().map((b) => b.title !== '')).toEqual([true, false]);
    expect(likes()[0]?.title).toContain('書いた人に通知され');
  });
});

it('同じ人が同時刻に同じ内容を書いても返信先とコピー先を区別できる', async () => {
  await show([mine, { ...mine, id: 'c-2' }], true);
  for (const action of ['返信', 'リンクをコピー', '編集', '削除', 'いいね 0']) {
    const names = [...document.querySelectorAll('button')]
      .filter((b) => b.textContent === action)
      .map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual([
      `${action} 佐藤のコメント 先に書いた #1`,
      `${action} 佐藤のコメント 先に書いた #2`,
    ]);
  }
});

it('操作の名前に入れる抜粋では、@ユーザー名 に添えた名前を読まない', async () => {
  const name = '<span class="mention-name">（鈴木 健）</span>';
  const html = `<p><a href="/users/ken" class="mention">@ken${name}</a> 見てください</p>`;
  await show([{ ...mine, html }], true);
  const reply = [...document.querySelectorAll('button')].find((b) => b.textContent === '返信');
  expect(reply?.getAttribute('aria-label')).toBe('返信 佐藤のコメント @ken 見てください #1');
});

it.each([
  ['コメントを書く欄', null, 'コメント'],
  ['返信の欄', '返信', '返信'],
  ['編集の欄', '編集', 'コメントを編集'],
])('%sで @ を打つと、そのノートを読めるかを付けた候補を頼む', async (_, open, label) => {
  users.list.mockReset().mockResolvedValue({ users: [] });
  await show([mine], true);
  if (open !== null) await press(open);
  const view = editor(label);
  if (!view) throw new Error(`${label}がない`);
  await act(async () => {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '@' } });
    view.dispatch({ selection: { anchor: 1 } });
    startCompletion(view);
  });
  await until(() => expect(users.list).toHaveBeenCalled());
  expect(users.list.mock.calls[0]?.[0]).toMatchObject({ noteId: 'n-1' });
});

describe('続きのあるコメントの一覧', () => {
  const second = { ...mine, id: 'c-second', body: '次のページ', html: '<p>次のページ</p>' };
  const showFirst = (initial = [mine]) =>
    act(async () =>
      root.render(
        <WithMessages>
          <Comments
            noteId="n-1"
            initial={initial}
            continues
            acceptsComments={false}
            writer={{ userId: 'u-1', editorMode: 'source', fileMaxMib: 100 }}
          />
        </WithMessages>,
      ),
    );

  it('先頭のページをすぐ出し、続きもすべて読んで出す', async () => {
    let finish = (_: unknown) => {};
    comments.list
      .mockResolvedValueOnce({ comments: [mine], nextCursor: 'next' })
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await showFirst();
    expect(text()).toContain('先に書いた');
    expect(text()).toContain('読み込み中');
    await act(async () => finish({ comments: [second], nextCursor: null }));
    expect(comments.list.mock.calls.map(([input]) => input.cursor)).toEqual([undefined, 'next']);
    expect(text()).toContain('先に書いた');
    expect(text()).toContain('次のページ');
    expect(text()).not.toContain('読み込み中');
  });

  it('続きを読んでいる間に、ページが読み直されて同じ先頭のページが届いても、読み込み中のまま', async () => {
    comments.list.mockReturnValue(new Promise(() => {}));
    await showFirst();
    await showFirst([{ ...mine }]);
    expect(text()).toContain('読み込み中');
  });

  it('すべて読んだあとに違う先頭のページが届いたら、続きを読み終えるまで、前の一覧を残す', async () => {
    comments.list.mockResolvedValue({ comments: [mine, second], nextCursor: null });
    await showFirst();
    let finish = (_: unknown) => {};
    comments.list.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const edited = { ...mine, body: '直した', html: '<p>直した</p>' };
    await showFirst([edited]);
    expect(text()).toContain('次のページ');
    expect(text()).not.toContain('読み込み中');
    await act(async () => finish({ comments: [edited, second], nextCursor: null }));
    expect(text()).toContain('直した');
    expect(text()).toContain('次のページ');
  });

  it('続きを読み込めなければ、先頭のページを残してそう知らせ、読み込み直せる', async () => {
    comments.list.mockRejectedValue(new Error('offline'));
    await showFirst();
    expect(text()).toContain('先に書いた');
    expect(text()).not.toContain('読み込み中');
    expect(alerts()).toHaveLength(1);
    comments.list.mockResolvedValue({ comments: [mine, second], nextCursor: null });
    await press('再読み込み');
    expect(alerts()).toEqual([]);
    expect(text()).toContain('次のページ');
  });
});
