// @vitest-environment jsdom
import { undo } from '@codemirror/commands';
import { ORPCError } from '@orpc/client';
import { EditorView } from 'codemirror';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { NoteDraft } from '../../lib/api';

const router = vi.hoisted(() => ({ bfcacheId: 'first', refresh: vi.fn(), replace: () => {} }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/notes/n/edit',
}));
const notes = vi.hoisted(() => ({
  update: vi.fn(),
  getDraft: vi.fn(),
  removeCoEditor: vi.fn(),
  changeVisibility: vi.fn(),
  takeOver: vi.fn(),
  publish: vi.fn(),
}));
vi.mock('../../lib/api', async (original) => ({
  ...(await original<typeof import('../../lib/api')>()),
  browserApi: {
    // 公開したノートの印（PublishedActions）
    notes: Object.assign(notes, {
      get: async () => ({ status: 'normal', author: { handle: 'me' } }),
    }),
    users: { get: async () => ({ pickedNotes: [] }) },
    recordUsage: async () => {},
    preview: async () => ({ html: '<p>本文</p>' }),
  },
}));

import { WithMessages } from '../../i18n/testing';
import { settlePendingSaves } from '../../lib/pending-saves';
import { LOOK_INTERVAL_MS } from './being-edited';
import { NoteEditor } from './note-editor';

const person = (id: string, displayName: string) => ({
  id,
  handle: id,
  displayName,
  disabled: false,
});
const TARO = person('taro', '太郎');
const HANAKO = person('hanako', '花子');
/** 書いている人（この画面を見ている人とは限らない） */
const editing = (editor: typeof TARO): NonNullable<NoteDraft['editing']> => ({
  generation: 3,
  editor,
  startedAt: '2026-12-25T10:00:00+09:00',
  lastEditedAt: '2026-12-25T10:05:00+09:00',
});

/** サーバーにある下書き。太郎のノートで、花子が共同編集者 */
let server: NoteDraft;
let count = 0;
let root: Root;
/** userId の人が書く画面を開く */
const open = (userId = TARO.id, besideList = false) =>
  act(async () =>
    root.render(
      <WithMessages>
        <NoteEditor
          note={server}
          fileMaxMib={100}
          editorMode="source"
          userId={userId}
          besideList={besideList}
        />
      </WithMessages>,
    ),
  );
const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const view = () => {
  const element = document.querySelector<HTMLElement>('.cm-editor');
  const found = element && EditorView.findFromDOM(element);
  if (!found) throw new Error('エディターがない');
  return found;
};
const doc = () => view().state.doc.toString();
const write = (text: string) =>
  act(async () => view().dispatch({ changes: { from: view().state.doc.length, insert: text } }));
const title = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="タイトル"]');
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === name);
const press = (name: string) =>
  act(async () => {
    const found = button(name);
    if (found === undefined) throw new Error(`「${name}」のボタンがない`);
    found.click();
  });
/** ほかのタブやアプリから戻ってくる */
const returnToTab = () =>
  act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
const shows = (text: string) => document.body.textContent?.includes(text) ?? false;
/** 花子が書いていて、太郎の保存は断られる */
const hanakoWrites = (markdown: string) => {
  server = { ...server, markdown, version: server.version + 1, editing: editing(HANAKO) };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  // jsdom にはない
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  Element.prototype.checkVisibility ??= () => false;
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  count += 1;
  server = {
    trashScope: 'a'.repeat(64),
    createdByType: 'human',
    id: `n-${count}`,
    title: '手順書',
    tags: [],
    emoji: null,
    aiGenerated: false,
    markdown: '本文',
    visibility: 'public',
    version: 1,
    publishedRevision: null,
    readers: [],
    coEditors: [HANAKO],
    editing: null,
    hasUnpublishedChanges: true,
    hasUnpublishedAgentEdits: false,
    relationIds: [],
    relationsChanged: false,
    lastEditedByType: 'human',
    acceptsComments: true,
    secrets: { findings: [], complete: true },
    updatedAt: '2026-12-25T10:00:00+09:00',
  };
  router.refresh.mockReset();
  notes.getDraft.mockReset().mockImplementation(async () => server);
  notes.update.mockReset().mockImplementation(async ({ body }) => {
    if (server.editing !== null && server.editing.editor.id !== TARO.id) {
      throw new ORPCError('NOTE_BEING_EDITED', {
        defined: true,
        status: 409,
        data: { current: server },
      });
    }
    server = { ...server, ...body, version: server.version + 1, editing: editing(TARO) };
    return server;
  });
  notes.takeOver.mockReset().mockImplementation(async () => {
    server = { ...server, editing: { ...editing(TARO), lastEditedAt: null } as never };
    return server;
  });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  await settlePendingSaves();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('ほかの人が編集しているノートを開いたら、だれが書いているかを出し、どの欄も書かせない', async () => {
  hanakoWrites('花子の文');
  await open();
  expect(shows('花子さんが編集しています')).toBe(true);
  expect(title()?.readOnly).toBe(true);
  await write('割り込み');
  expect(doc()).toBe('花子の文');
});

it('待っている間、書かれた内容を映し、編集が終わったら書けるようにする', async () => {
  hanakoWrites('花子の文');
  await open();
  hanakoWrites('花子の文の続き');
  await pass(LOOK_INTERVAL_MS);
  expect(doc()).toBe('花子の文の続き');
  expect(shows('花子さんが編集しています')).toBe(true);

  server = { ...server, editing: null };
  await pass(LOOK_INTERVAL_MS);
  expect(shows('花子さんが編集しています')).toBe(false);
  expect(title()?.readOnly).toBe(false);
  await write('。太郎も書く');
  await pass(1500);
  expect(server.markdown).toBe('花子の文の続き。太郎も書く');
});

it('画面を開いたまま交代したら、確認に一度失敗しても次の確認で知らせる', async () => {
  await open();
  notes.getDraft.mockRejectedValueOnce(new TypeError('offline'));
  hanakoWrites('花子の文');
  await pass(LOOK_INTERVAL_MS);
  expect(doc()).toBe('本文');
  await pass(LOOK_INTERVAL_MS);
  expect(shows('花子さんが編集しています')).toBe(true);
  expect(title()?.readOnly).toBe(true);
  expect(doc()).toBe('花子の文');
});

it('題を直し始めたら定期確認を待たずに交代を知らせ、確認中に書いた本文も残す', async () => {
  server = { ...server, editing: editing(TARO) };
  await open();
  hanakoWrites('花子の文');
  let answer = (_: NoteDraft) => {};
  notes.getDraft.mockReturnValueOnce(
    new Promise<NoteDraft>((resolve) => {
      answer = resolve;
    }),
  );
  const field = title();
  if (!field) throw new Error('タイトル欄がない');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      field,
      '手元で直した題',
    );
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(notes.getDraft).toHaveBeenCalledOnce();
  expect(shows('保存済み')).toBe(false);
  await write('。太郎の続き');
  await act(async () => answer(server));
  expect(shows('花子さんが編集しています')).toBe(true);
  expect(shows('保存できていない入力が残っています')).toBe(true);
  expect(button('手元の原稿をコピー')).toBeDefined();
  expect(title()?.value).toBe('手元で直した題');
  expect(doc()).toBe('本文。太郎の続き');
  await pass(1500);
  expect(notes.update).not.toHaveBeenCalled();
  expect(server.markdown).toBe('花子の文');
  await press('編集を引き継ぐ');
  await press('最新の内容を読み込む');
  expect(title()?.value).toBe('手順書');
  expect(doc()).toBe('花子の文');
});

it('続けて打つ間は一度だけ交代を確かめ、保存後にまた書き始めたら確かめ直す', async () => {
  await open();
  await write('あ');
  await write('い');
  expect(notes.getDraft).toHaveBeenCalledOnce();
  await pass(1500);
  expect(server.markdown).toBe('本文あい');
  hanakoWrites('花子の文');
  await write('う');
  expect(shows('花子さんが編集しています')).toBe(true);
  expect(doc()).toBe('本文あいう');
  await press('編集を引き継ぐ');
  await press('最新の内容を読み込む');
});

it('交代の確認と入力が重なっても、手元の文字と相手の保存を両方残す', async () => {
  await open();
  await pass(LOOK_INTERVAL_MS - 1);
  await write('。太郎の続き');
  hanakoWrites('花子の文');
  await pass(1);
  expect(button('手元の原稿をコピー')).toBeDefined();
  await pass(LOOK_INTERVAL_MS);
  expect(doc()).toBe('本文。太郎の続き');
  expect(server.markdown).toBe('花子の文');
  await press('編集を引き継ぐ');
  await press('最新の内容を読み込む');
  expect(doc()).toBe('花子の文');
});

it('ほかのタブで非公開にした後、共同編集者を外しても招待欄を出さない', async () => {
  await open();
  server = { ...server, visibility: 'private', coEditors: [] };
  notes.removeCoEditor.mockResolvedValueOnce(server);
  await press('共同編集者: 1 人');
  const remove = document.querySelector<HTMLButtonElement>('button[aria-label="花子さんを外す"]');
  expect(remove).not.toBeNull();
  await act(async () => remove?.click());
  expect(notes.removeCoEditor).toHaveBeenCalledOnce();
  expect(shows('共同編集者:')).toBe(false);
  expect(shows('ほかの画面で公開範囲が変更されたため')).toBe(true);
});

it.each([
  { closed: false, where: '開いた面の中' },
  { closed: true, where: '上の行' },
])('共同編集者を外せなかったわけは、$where に 1 回だけ出す', async ({ closed }) => {
  await open();
  let refuse = (_: Error) => {};
  notes.removeCoEditor.mockImplementationOnce(() => new Promise((_, reject) => (refuse = reject)));
  await press('共同編集者: 1 人');
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="花子さんを外す"]')?.click(),
  );
  // 応答を待つ間に面を閉じることがある
  if (closed) await press('共同編集者: 1 人');
  await act(async () => refuse(new Error('届かない')));
  const failures = [...document.querySelectorAll('[role=alert]')].filter((alert) =>
    alert.textContent?.includes('共同編集者を変更できませんでした'),
  );
  expect(failures).toHaveLength(1);
  expect(failures[0]?.closest('[role=dialog]') === null).toBe(closed);
});

it('共同編集者を続けて外してすぐに面を閉じても、どちらも外す', async () => {
  const JIRO = person('jiro', '次郎');
  server = { ...server, coEditors: [HANAKO, JIRO] };
  await open();
  const answers: (() => void)[] = [];
  notes.removeCoEditor.mockImplementation(
    ({ handle }: { handle: string }) =>
      new Promise((resolve) => {
        answers.push(() => {
          server = { ...server, coEditors: server.coEditors.filter((p) => p.handle !== handle) };
          resolve(server);
        });
      }),
  );
  await press('共同編集者: 2 人');
  await act(async () => {
    for (const name of ['花子', '次郎'])
      document.querySelector<HTMLButtonElement>(`button[aria-label="${name}さんを外す"]`)?.click();
  });
  await press('共同編集者: 2 人');
  await act(async () => answers[0]?.());
  await act(async () => answers[1]?.());
  expect(notes.removeCoEditor.mock.calls.map(([input]) => input.handle)).toEqual([
    'hanako',
    'jiro',
  ]);
  expect(shows('共同編集者: なし')).toBe(true);
  notes.removeCoEditor.mockReset();
});

it('面を開いている間に非公開へ変わったら、公開に戻っても面をひとりでに開かない', async () => {
  await open();
  await press('共同編集者: 1 人');
  const shared = server;
  server = { ...server, visibility: 'private', coEditors: [] };
  notes.removeCoEditor.mockResolvedValueOnce(server);
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="花子さんを外す"]')?.click(),
  );
  expect(shows('共同編集者:')).toBe(false);
  server = { ...shared, version: shared.version + 1 };
  await write('。続き');
  await pass(1500);
  expect(button('共同編集者: 1 人')?.getAttribute('aria-expanded')).toBe('false');
});

it('共同編集者のいないノートでタブに戻っても、公開を止めた理由を残す', async () => {
  server = { ...server, coEditors: [] };
  await open();
  notes.publish.mockImplementationOnce(async () => {
    server = { ...server, visibility: 'private' };
    throw new ORPCError('PUBLISH_TARGET_CHANGED', {
      defined: true,
      status: 409,
      data: { current: server },
    });
  });
  await press('公開設定へ');
  await pass(0);
  await press('全員に公開');
  await pass(0);
  expect(shows('いまの公開先:')).toBe(true);
  await returnToTab();
  expect(shows('いまの公開先:')).toBe(true);
});

it('共同編集者がいない間は定期的に読み直さない', async () => {
  server = { ...server, coEditors: [] };
  await open();
  await pass(LOOK_INTERVAL_MS);
  expect(notes.getDraft).not.toHaveBeenCalled();
  server = { ...server, coEditors: [HANAKO] };
  await returnToTab();
  hanakoWrites('花子の文');
  await pass(LOOK_INTERVAL_MS);
  expect(shows('花子さんが編集しています')).toBe(true);
});

it('「編集を引き継ぐ」で書けるようになり、本文から続けられる', async () => {
  hanakoWrites('花子の文');
  await open();
  await press('編集を引き継ぐ');
  expect(notes.takeOver).toHaveBeenCalledOnce();
  expect(shows('花子さんが編集しています')).toBe(false);
  expect(document.activeElement).toBe(document.querySelector('.cm-content'));
});

it('書いている間に引き継がれたら、保存できていない入力を残して知らせ、引き継ぎ返すと保存する', async () => {
  await open();
  await write('。太郎の続き');
  server = { ...server, editing: editing(HANAKO) };
  await pass(1500);
  expect(shows('保存できていない入力が残っています')).toBe(true);
  expect(doc()).toBe('本文。太郎の続き');
  expect(button('手元の原稿をコピー')).toBeDefined();
  await press('編集を引き継ぐ');
  await pass(0);
  expect(server.markdown).toBe('本文。太郎の続き');
});

it('引き継ぐ前に交代していれば、交代後の人を表示して確認し直す', async () => {
  hanakoWrites('花子の文');
  await open();
  const next = {
    ...server,
    version: server.version + 1,
    markdown: '次郎の追記',
    editing: { ...editing(person('jiro', '次郎')), generation: 4 },
  };
  notes.takeOver.mockRejectedValueOnce(
    new ORPCError('CONFLICT', { defined: true, status: 409, data: { current: next } }),
  );
  await press('編集を引き継ぐ');
  expect(notes.takeOver).toHaveBeenCalledTimes(1);
  expect(notes.takeOver.mock.calls[0]?.[0].body).toEqual({ sessionGeneration: 3 });
  expect(doc()).toBe('次郎の追記');
  expect(shows('次郎さんが編集しています')).toBe(true);
  expect(shows('編集を引き継ぎませんでした')).toBe(true);
  await press('編集を引き継ぐ');
  expect(notes.takeOver.mock.calls[1]?.[0].body).toEqual({ sessionGeneration: 4 });
});

it('引き継げなければ、わけを出し、もう一度押せる', async () => {
  hanakoWrites('花子の文');
  await open();
  notes.takeOver.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await press('編集を引き継ぐ');
  expect(shows('編集を引き継げませんでした')).toBe(true);
  await press('編集を引き継ぐ');
  expect(shows('花子さんが編集しています')).toBe(false);
});

it('ほかのタブから戻ったときに、離れている間に書き始めた人がいれば、打つ前に知らせる', async () => {
  await open();
  hanakoWrites('花子の文');
  await returnToTab();
  expect(shows('花子さんが編集しています')).toBe(true);
  expect(doc()).toBe('花子の文');
});

it('待っている間に共同編集者から外されたら、ページを読み直す', async () => {
  hanakoWrites('花子の文');
  await open();
  notes.getDraft.mockRejectedValue(new ORPCError('NOT_FOUND', { defined: true, status: 404 }));
  await pass(LOOK_INTERVAL_MS);
  expect(router.refresh).toHaveBeenCalled();
});

it('共同編集者には、持ち主だけができる「ゴミ箱へ移す」と公開先の選択を出さない', async () => {
  await open(HANAKO.id);
  expect(shows('ゴミ箱')).toBe(false);
  expect(button('公開範囲')).toBeUndefined();
  await press('公開設定へ');
  expect(document.querySelector('[role=radiogroup]')).toBeNull();
  expect(shows('公開先を変更できるのは、ノートの持ち主だけです')).toBe(true);
});

it('公開範囲を変えたら、続けて書いて保存しても元に戻さず、公開の確認にも変えた公開先を出す', async () => {
  server = { ...server, coEditors: [] };
  await open();
  await press('公開範囲');
  const radio = [...document.querySelectorAll('label')].find((l) => l.textContent === '非公開');
  await act(async () => radio?.querySelector<HTMLElement>('[role=radio]')?.click());
  const before = server;
  notes.changeVisibility.mockImplementationOnce(async () => ({ ...before, visibility: 'private' }));
  await press('変更を反映');
  await press('閉じる');
  // 保存の応答は、公開範囲を変える前に読んだものが遅れて届くことがある
  await write('。続き');
  server = { ...server, visibility: 'private' };
  await pass(1500);
  expect(doc()).toBe('本文。続き');
  await press('公開設定へ');
  await pass(0);
  expect(button('非公開で確定')).toBeDefined();
});

it('ほかの人が書いた本文を映しても、公開できなかった知らせは消えない', async () => {
  notes.publish.mockRejectedValue(
    new ORPCError('BODY_TOO_COMPLEX', { defined: true, status: 422 }),
  );
  await open();
  await press('公開設定へ');
  await pass(0);
  await press('全員に公開');
  await pass(0);
  const failed = '公開できませんでした';
  expect(shows(failed)).toBe(true);
  hanakoWrites('花子の文');
  await returnToTab();
  expect(doc()).toBe('花子の文');
  expect(shows(failed)).toBe(true);
});

it('共同編集者がいるノートに秘密情報のおそれがあれば、下書きが見えるのは持ち主と共同編集者だけだと案内する', async () => {
  // 調べきれなかったときも、同じ案内を出す
  server = { ...server, secrets: { findings: [], complete: false } };
  await open();
  expect(shows('このノートの持ち主と共同編集者だけに見えます')).toBe(true);
});

it('ほかのタブから戻って映した相手の文は、「元に戻す」で消えない', async () => {
  await open();
  await write('。太郎の続き');
  await pass(1500);
  hanakoWrites('本文。太郎の続き。花子の文');
  server = { ...server, editing: null };
  await returnToTab();
  expect(doc()).toBe('本文。太郎の続き。花子の文');
  await act(async () => {
    undo(view());
  });
  expect(doc()).toContain('花子の文');
});

it('一覧の隣では、待っている間は一覧を読み直さず、書けるようになったら読み直す', async () => {
  hanakoWrites('花子の文');
  await open(TARO.id, true);
  hanakoWrites('花子の文の続き');
  await pass(LOOK_INTERVAL_MS);
  expect(router.refresh).not.toHaveBeenCalled();
  server = { ...server, editing: null };
  await pass(LOOK_INTERVAL_MS);
  expect(router.refresh).toHaveBeenCalledOnce();
});

it('公開したあとにほかのタブへ行って戻っても、公開した結果を出したままにする', async () => {
  notes.publish.mockImplementation(async () => {
    server = { ...server, publishedRevision: 1, hasUnpublishedChanges: false };
    return server;
  });
  await open();
  await press('公開設定へ');
  await pass(0);
  await press('全員に公開');
  await pass(0);
  const done = '全員に公開しました';
  expect(shows(done)).toBe(true);
  await returnToTab();
  expect(shows(done)).toBe(true);
});

it('最新の内容を読み込む間に外した共同編集者を古い応答で戻さない', async () => {
  await open();
  await write('。太郎の続き');
  server = { ...server, markdown: '別の文', version: 5 };
  notes.update.mockRejectedValueOnce(
    new ORPCError('CONFLICT', { defined: true, status: 409, data: { current: server } }),
  );
  await pass(1500);
  let answer = (_: NoteDraft) => {};
  notes.getDraft.mockReturnValueOnce(
    new Promise<NoteDraft>((resolve) => {
      answer = resolve;
    }),
  );
  await press('最新の内容を読み込む');
  const before = server;
  server = { ...server, coEditors: [] };
  notes.removeCoEditor.mockResolvedValueOnce(server);
  await press('共同編集者: 1 人');
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="花子さんを外す"]')?.click(),
  );
  expect(shows('共同編集者: なし')).toBe(true);
  await act(async () => answer(before));
  expect(doc()).toBe('別の文');
  expect(shows('共同編集者: なし')).toBe(true);
});

it('食い違いで最新の内容を読み込んだとき、ほかの人が編集していれば、書かせずに待つ', async () => {
  await open();
  await write('。太郎の続き');
  server = { ...server, markdown: '花子の文', version: 5 };
  notes.update.mockRejectedValueOnce(
    new ORPCError('CONFLICT', { defined: true, status: 409, data: { current: server } }),
  );
  await pass(1500);
  hanakoWrites('花子の文の続き');
  await press('最新の内容を読み込む');
  expect(doc()).toBe('花子の文の続き');
  expect(shows('花子さんが編集しています')).toBe(true);
  expect(title()?.readOnly).toBe(true);
});

it('開いていた「表を編集」は、ほかの人が編集していて反映できなければ、閉じずにわけを出す', async () => {
  server = { ...server, markdown: '| a | b |\n| --- | --- |\n| 1 | 2 |' };
  await open();
  await press('表を編集');
  const cell = document.querySelector<HTMLTextAreaElement>('[role=dialog] textarea');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      cell,
      '太郎',
    );
    cell?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  hanakoWrites(server.markdown);
  await returnToTab();
  await press('変更を反映');
  expect(shows('ほかの人が編集しているため、本文に反映できませんでした')).toBe(true);
  server = { ...server, editing: null };
  await pass(LOOK_INTERVAL_MS);
  await press('変更を反映');
  expect(document.querySelector('[role=dialog]')).toBeNull();
  expect(doc()).toContain('太郎');
});

it('開いていた絵文字の一覧で選んでも、ほかの人が編集している間は受け取らない', async () => {
  await open();
  await act(async () => {
    document.querySelector<HTMLElement>('button[aria-label^="絵文字"]')?.click();
  });
  const option = [...document.querySelectorAll<HTMLElement>('button[aria-pressed]')].at(0);
  if (option === undefined) throw new Error('絵文字の一覧がない');
  hanakoWrites('花子の文');
  await returnToTab();
  await act(async () => option.click());
  expect(shows('保存できていない入力が残っています')).toBe(false);
  hanakoWrites('花子の文の続き');
  await pass(LOOK_INTERVAL_MS);
  expect(doc()).toBe('花子の文の続き');
});
