// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { EditorView } from 'codemirror';
import { Activity, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NoteDraft } from '../../lib/api';

const router = vi.hoisted(() => ({ bfcacheId: 'first', refresh: () => {}, replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/notes/n/edit',
}));
const api = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  getDraft: vi.fn(),
  upload: vi.fn(),
  me: vi.fn(),
}));
vi.mock('../../lib/api', async (original) => ({
  ...(await original<typeof import('../../lib/api')>()),
  browserApi: {
    notes: {
      create: api.create,
      update: api.update,
      getDraft: api.getDraft,
      get: async () => ({ status: 'normal', author: { handle: 'me' } }),
    },
    users: { get: async () => ({ pickedNotes: [] }) },
    attachments: { upload: api.upload },
    me: { get: api.me },
  },
}));

// jsdom には canvas がないので、画像の編集は、書き出しが終わるまでを偽物にする
const photo = vi.hoisted(() => ({
  exported: (_: File) => {},
  edit: (_: unknown) => {},
  close: () => {},
  opened: null as unknown,
}));
vi.mock('./photo-dialog', () => ({
  PhotoDialog: ({
    initial,
    onEdit,
    onSave,
    onClose,
  }: {
    initial: unknown;
    onEdit: (history: unknown) => void;
    onSave: (file: File) => void;
    onClose: () => void;
  }) => {
    photo.exported = onSave;
    photo.edit = onEdit;
    photo.close = onClose;
    photo.opened = initial;
    return null;
  },
}));

import { WithMessages } from '../../i18n/testing';
import { leftEditors } from '../../lib/left-editors';
import { settlePendingSaves } from '../../lib/pending-saves';
import { writerSignedIn } from '../../lib/signed-in';
import { asksBeforeUnload } from '../../lib/testing/asks-before-unload';
import { parseView } from '../../lib/testing/parsed-state';
import { rememberTrashed } from '../../lib/trashed-notes';
import { NoteEditor } from './note-editor';

/** サーバーにある下書き。update を受け付けるたびに版を進める */
let server: NoteDraft;
let notes = 0;
const accept = async ({ body }: { body: Partial<NoteDraft> }) => {
  server = { ...server, ...body, version: server.version + 1 };
  return server;
};

let root: Root;
/**
 * 書く画面のページ。shown が false なら、ほかのページへ移って隠れている。note はページを開いたときにサーバーが読んだ下書き。
 * 開いた人がログインしている人になる
 */
const page = (note: NoteDraft, shown = true, userId = 'u') =>
  act(async () => {
    writerSignedIn(userId, true);
    root.render(
      <WithMessages>
        <Activity mode={shown ? 'visible' : 'hidden'}>
          <NoteEditor note={note} editorMode="source" fileMaxMib={100} userId={userId} />
        </Activity>
      </WithMessages>,
    );
  });
/** リンクで開き直す */
const reopen = (note: NoteDraft) => {
  router.bfcacheId = `${router.bfcacheId}+`;
  return page(note);
};
const view = () => {
  const element = document.querySelector<HTMLElement>('.cm-editor');
  const found = element && EditorView.findFromDOM(element);
  if (!found) throw new Error('エディターがない');
  return found;
};
const doc = () => view().state.doc.toString();
const write = (text: string) =>
  act(async () => view().dispatch({ changes: { from: view().state.doc.length, insert: text } }));
const status = () =>
  ['保存済み', '未保存', '保存中', '保存できていません'].filter((label) =>
    [...document.querySelectorAll('[role=status]')].some((s) => s.textContent?.includes(label)),
  );
const press = (name: string) =>
  act(async () => {
    const button = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === name || b.getAttribute('aria-label') === name,
    );
    if (button === undefined) throw new Error(`「${name}」のボタンがない`);
    button.click();
  });
/** 「添付」のボタンでファイルを選ぶ */
const attach = (name: string) =>
  act(async () => {
    const input = document.querySelector<HTMLInputElement>('input[type=file]');
    if (input === null) throw new Error('ファイルの欄がない');
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: [new File(['x'], name, { type: 'application/zip' })],
    });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });

/** 図のエディターの枠からの知らせ */
const fromEditor = (message: object) =>
  act(async () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: JSON.stringify(message),
        source: document.querySelector('iframe')?.contentWindow ?? null,
      }),
    );
  });

beforeEach(() => {
  // だれがログインしているかはテストの間で残り、前のテストの人のままだと原稿が隠れる
  writerSignedIn('u', true);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  // jsdom にはない
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Element.prototype.checkVisibility ??= () => false;
  window.scrollBy = () => {};
  for (const call of Object.values(api)) call.mockReset();
  router.replace.mockReset();
  api.getDraft.mockImplementation(async () => server);
  api.me.mockResolvedValue({ id: 'u' });
  server = {
    trashScope: 'a'.repeat(64),
    createdByType: 'human',
    // 離れたあとに残る入力がテストの間で混ざらないよう、別のノートにする
    id: `n-${++notes}`,
    title: '手順書',
    tags: [],
    emoji: null,
    aiGenerated: false,
    markdown: '一',
    visibility: 'public',
    version: 1,
    publishedRevision: null,
    readers: [],
    coEditors: [],
    editing: null,
    hasUnpublishedChanges: true,
    hasUnpublishedAgentEdits: false,
    relationIds: [],
    relationsChanged: false,
    lastEditedByType: 'human',
    acceptsComments: true,
    secrets: { findings: [], complete: true },
    updatedAt: '2026-12-24T10:00:00+09:00',
  };
  const container = document.createElement('div');
  container.dataset.layout = 'editor';
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  api.update.mockImplementation(accept);
  await act(async () => root.unmount());
  expect(await settlePendingSaves()).toBe(true);
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('未完了タスクのリンクから開く', () => {
  beforeEach(() => {
    server.markdown = '- [ ] 同じ文\n本文\n- [ ] 同じ文';
  });
  afterEach(() => window.history.replaceState(null, '', '/'));

  it('前に離れた位置よりも選んだ行を優先し、同じ文のどちらも書き換えない', async () => {
    window.history.replaceState(null, '', '#task-1-1');
    await page(server);
    expect(view().state.selection.main.head).toBe(view().state.doc.line(1).to);
    await page(server, false);
    window.history.replaceState(null, '', '#task-1-3');
    await reopen(server);
    expect(view().state.selection.main.head).toBe(view().state.doc.line(3).to);
    expect(doc()).toBe(server.markdown);
    expect(api.update).not.toHaveBeenCalled();
  });

  it('古い版から開くと、原稿を変更せず最新の一覧を案内する', async () => {
    window.history.replaceState(null, '', '#task-0-3');
    await page(server);
    expect(document.body.textContent).toContain('一覧を開いたときと本文が違う');
    expect(document.querySelector('a[href="/me/notes/tasks"]')).not.toBeNull();
    expect(doc()).toBe(server.markdown);
  });

  it('書き足して開き直したら、古いリンクを使わず離れた位置に戻る', async () => {
    window.history.replaceState(null, '', '/me/notes/n?from=list#task-1-3');
    await page(server);
    api.update.mockImplementation(accept);
    await act(async () => view().dispatch(view().state.replaceSelection('追記')));
    await act(async () => {
      await settlePendingSaves();
    });
    await page(server, false);
    await reopen(server);
    expect(document.body.textContent).not.toContain('一覧を開いたときと本文が違う');
    expect(view().state.selection.main.head).toBe(server.markdown.length);
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(
      '/me/notes/n?from=list',
    );
  });

  it.each(['public', 'private', 'restricted'] as const)(
    '古いリンクでも選び直した行は操作でき、公開状況に合う案内が出る（%s）',
    async (visibility) => {
      server.visibility = visibility;
      server.publishedRevision = 1;
      window.history.replaceState(null, '', '#task-0-3');
      await page(server);
      await act(async () => {
        view().dispatch({ selection: { anchor: server.markdown.length } });
        parseView(view());
      });
      expect(document.body.textContent).toContain('3 行目を完了');
      expect(document.body.textContent?.includes('公開し直してください')).toBe(
        visibility === 'public',
      );
      expect(document.body.textContent?.includes('もう一度確定してください')).toBe(
        visibility !== 'public',
      );
    },
  );

  it.each([
    [false, 600, null],
    [true, 20, -230],
    [true, 200, null],
    [true, 600, 350],
  ] as const)(
    '画面を縮めたとき、入力中で隠れる行だけを戻す（%s, %s）',
    async (focused, y, amount) => {
      vi.stubGlobal('visualViewport', null);
      vi.stubGlobal('innerHeight', 400);
      await page(server);
      const editor = view();
      vi.spyOn(editor, 'hasFocus', 'get').mockReturnValue(focused);
      vi.spyOn(editor, 'coordsAtPos').mockReturnValue(new DOMRect(0, y, 1, 20));
      const bar = document.querySelector<HTMLElement>('[data-body-bar]');
      if (!bar) throw new Error('本文のバーがない');
      vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 100));
      const scroll = vi.fn();
      vi.stubGlobal('scrollBy', scroll);
      // jsdom の描画は setTimeout で進み、偽の時計のテストが描画を待たせたまま終わると、そのあと二度と来ない。テストが進める
      const frames: FrameRequestCallback[] = [];
      vi.stubGlobal('requestAnimationFrame', (draw: FrameRequestCallback) => frames.push(draw));
      window.dispatchEvent(new Event('resize'));
      expect(frames).toHaveLength(1);
      frames[0]?.(0);
      if (amount === null) expect(scroll).not.toHaveBeenCalled();
      else expect(scroll).toHaveBeenCalledWith(0, amount);
    },
  );

  it('選んだ行だけを下書きで完了・取り消しできる', async () => {
    window.history.replaceState(null, '', '#task-1-3');
    await page(server);
    await act(async () => parseView(view()));
    const original = server.markdown;
    api.update.mockImplementation(accept);
    await press('3 行目を完了');
    expect(doc()).toBe('- [ ] 同じ文\n本文\n- [x] 同じ文');
    expect(document.body.textContent).toContain('下書きに保存します。');
    expect(document.body.textContent).not.toContain('公開し直してください');
    expect(document.body.textContent).not.toContain('もう一度確定してください');
    await act(async () => {
      expect(await settlePendingSaves()).toBe(true);
    });
    expect(server.markdown).toBe(doc());
    await act(async () => parseView(view()));
    await press('3 行目を未完了に戻す');
    expect(doc()).toBe(original);
  });

  it('コードの例を完了できる項目として扱わない', async () => {
    server.markdown = '```\n- [ ] 例\n```';
    window.history.replaceState(null, '', '#task-1-2');
    await page(server);
    await act(async () => parseView(view()));
    expect(document.body.textContent).not.toContain('2 行目を完了');
  });

  it('改行が CRLF でも同じ行を開く', async () => {
    server.markdown = server.markdown.replaceAll('\n', '\r\n');
    window.history.replaceState(null, '', '#task-1-3');
    await page(server);
    expect(view().state.selection.main.head).toBe(view().state.doc.line(3).to);
  });

  it('未保存の入力が残る原稿に一覧の行を当てはめない', async () => {
    await page(server);
    api.update.mockRejectedValue(new TypeError('Failed to fetch'));
    await write('追記');
    await page(server, false);
    window.history.replaceState(null, '', '#task-1-3');
    await reopen(server);
    expect(doc()).toBe(`${server.markdown}追記`);
    expect(view().state.selection.main.head).toBe(0);
  });

  it.each(['#task-0-3', '#task-1-4', '#task-1-0'])(
    '古い版や本文にない行には移らない（%s）',
    async (hash) => {
      window.history.replaceState(null, '', hash);
      await page(server);
      expect(view().state.selection.main.head).toBe(0);
    },
  );
});

describe('末尾に書き足す', () => {
  beforeEach(() => {
    server.markdown = '一\n二\n三';
  });
  afterEach(() => window.history.replaceState(null, '', '/'));
  const caret = () => view().state.selection.main;

  it('「末尾へ移動」を押すと、本文を変えずにカーソルが末尾に入り、そのまま書ける', async () => {
    await page(server);
    await act(async () => view().dispatch({ selection: { anchor: 0, head: 3 } }));
    await press('末尾へ移動');
    expect([caret().anchor, caret().head]).toEqual([5, 5]);
    expect(document.activeElement).toBe(view().contentDOM);
    expect(doc()).toBe('一\n二\n三');
    expect(api.update).not.toHaveBeenCalled();
  });

  it('記事の下の「編集する」から開くと、前に離れた位置より末尾を優先し、読み込み直しでは繰り返さない', async () => {
    await page(server);
    await act(async () => view().dispatch({ selection: { anchor: 1 } }));
    await page(server, false);
    window.history.replaceState(null, '', '/notes/n/edit?from=list#end');
    await reopen(server);
    expect(caret().head).toBe(5);
    expect(document.activeElement).toBe(view().contentDOM);
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(
      '/notes/n/edit?from=list',
    );
    await act(async () => view().dispatch({ selection: { anchor: 1 } }));
    await page(server, false);
    await reopen(server);
    expect(caret().head).toBe(1);
  });

  it('保存できていない入力が残る原稿でも、その末尾に移る', async () => {
    await page(server);
    api.update.mockRejectedValue(new TypeError('Failed to fetch'));
    await write('追記');
    await page(server, false);
    window.history.replaceState(null, '', '#end');
    await reopen(server);
    expect(doc()).toBe('一\n二\n三追記');
    expect(caret().head).toBe(7);
  });
});

describe('保存できていないまま、ほかのページへ移った', () => {
  it('同じノートを開き直したら、サーバーの下書きではなく書いた内容を出し、保存できていないと知らせる', async () => {
    const opened = server;
    await page(opened);
    api.update.mockRejectedValue(new TypeError('Failed to fetch'));
    await write('二');
    await page(opened, false);
    expect(api.update).toHaveBeenCalledTimes(1);

    await reopen(opened);
    expect(doc()).toBe('一二');
    expect(status()).toEqual(['保存できていません']);

    api.update.mockImplementation(accept);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(server.markdown).toBe('一二');
    expect(status()).toEqual(['保存済み']);
  });

  it('ほかのタブで別の人がログインして描き直したら、前の人の書きかけを見せない', async () => {
    const opened = server;
    await page(opened);
    api.update.mockRejectedValue(new TypeError('Failed to fetch'));
    await write('二');
    await page(opened, false);
    await page(opened);
    expect(status()).toEqual(['保存できていません']);

    await page(opened, true, 'other');
    expect(doc()).toBe('一');
    expect(status()).toEqual(['保存済み']);

    await page(opened);
    expect(doc()).toBe('一二');
  });

  it('保存が返る前に読んだ下書きで開き直しても、書いた内容から続け、自分の保存と食い違わない', async () => {
    const opened = server;
    let answer = () => {};
    await page(opened);
    api.update.mockImplementationOnce(
      (request) =>
        new Promise((resolve) => {
          answer = () => resolve(accept(request));
        }),
    );
    await write('二');
    await page(opened, false);
    await reopen(opened);
    expect(doc()).toBe('一二');
    api.update.mockImplementation(accept);
    await write('三');
    await act(async () => answer());
    await act(async () => {
      expect(await settlePendingSaves()).toBe(true);
    });
    expect(server).toMatchObject({ markdown: '一二三', version: 3 });
    expect(api.update.mock.calls.map(([request]) => request.headers)).toEqual([
      { 'if-match': '"1"' },
      { 'if-match': '"2"' },
    ]);
  });
});

it('同じノートの書く画面を 2 つ通ったあと「戻る」で前の画面に来たら、残した原稿の続きを出す。一覧の絞り込みは URL に残る', async () => {
  window.history.replaceState(null, '', '/me/notes/n?tag=手順');
  const shown = (first: boolean) =>
    act(async () =>
      root.render(
        <WithMessages>
          {[true, false].map((beside) => (
            <Activity key={String(beside)} mode={beside === first ? 'visible' : 'hidden'}>
              <NoteEditor note={server} editorMode="source" fileMaxMib={100} userId="u" />
            </Activity>
          ))}
        </WithMessages>,
      ),
    );
  // 一覧の横の書く画面から「広げる」で移り、書いて保存できないまま戻る
  await shown(true);
  await shown(false);
  api.update.mockRejectedValue(new TypeError('Failed to fetch'));
  const wide = EditorView.findFromDOM(
    [...document.querySelectorAll<HTMLElement>('.cm-editor')].at(-1) as HTMLElement,
  );
  await act(async () => wide?.dispatch({ changes: { from: 0, insert: '二' } }));
  await shown(true);
  // 隠れた画面のものを除いた、見えている書く画面
  const back = EditorView.findFromDOM(document.querySelector('.cm-editor') as HTMLElement);
  expect(back?.state.doc.toString()).toBe('二一');
  expect(router.replace).not.toHaveBeenCalled();
  expect(window.location.search).toBe(`?tag=${encodeURIComponent('手順')}`);
  window.history.replaceState(null, '', '/');
});

describe('作成の応答を待つ間にほかの画面へ移った', () => {
  const open = (userId = 'u') =>
    act(async () => {
      writerSignedIn(userId, true);
      root.render(
        <WithMessages>
          <NoteEditor note={null} editorMode="source" fileMaxMib={100} userId={userId} />
        </WithMessages>,
      );
    });

  const leave = async (beforeWriting = () => {}) => {
    window.history.replaceState(null, '', '/notes/new');
    await open();
    beforeWriting();
    let answer = () => {};
    api.create.mockImplementationOnce(
      (request) =>
        new Promise((resolve) => {
          answer = () => resolve(accept(request));
        }),
    );
    await write('連絡事項');
    const entry = window.history.state;
    window.history.pushState(null, '', '/me/notes');
    // 作成後に移った先を読み直すと、隠れていた書く画面は作り直される
    await act(async () => root.render(null));
    expect(api.create).toHaveBeenCalledOnce();
    await act(async () => answer());
    expect(window.location.pathname).toBe('/me/notes');
    return entry;
  };

  afterEach(() => window.history.replaceState(null, '', '/'));

  it('「戻る」で元の履歴に来たら、作った原稿の続きを出す', async () => {
    const entry = await leave();
    window.history.replaceState(entry, '', '/notes/new');
    await open();
    expect(doc()).toBe('連絡事項');
    expect(status()).toEqual(['保存済み']);
    expect(window.location.pathname).toBe(`/notes/${server.id}/edit`);
    expect(api.create).toHaveBeenCalledOnce();
  });

  it('「書く」を押し直して、Next.js が履歴の項目を書き換えたあとに書いても、「戻る」で続きを出す', async () => {
    const entry = await leave(() => window.history.replaceState(null, '', '/notes/new'));
    window.history.replaceState(entry, '', '/notes/new');
    await open();
    expect(doc()).toBe('連絡事項');
    expect(window.location.pathname).toBe(`/notes/${server.id}/edit`);
  });

  it('ほかの画面で続きを書いたら、戻った原稿にもその結果を反映する', async () => {
    const entry = await leave();
    server = { ...server, markdown: '連絡事項の追記', version: server.version + 1 };
    window.history.replaceState(entry, '', '/notes/new');
    await open();
    expect(doc()).toBe('連絡事項の追記');
    expect(api.create).toHaveBeenCalledOnce();
  });

  it('移った先の一覧から同じ原稿を開いて書き足したあとも、元の履歴から続きを開ける', async () => {
    const entry = await leave();
    window.history.pushState(null, '', `/me/notes/${server.id}`);
    api.update.mockImplementation(accept);
    await page(server);
    await write('の続き');
    await act(async () => root.render(null));
    window.history.replaceState(entry, '', '/notes/new');
    await open();
    expect(doc()).toBe('連絡事項の続き');
    expect(window.location.pathname).toBe(`/notes/${server.id}/edit`);
  });

  it('同じ URL でも、改めて「書く」を押したときは空の原稿から始める', async () => {
    await leave();
    window.history.pushState(null, '', '/notes/new');
    await open();
    expect(doc()).toBe('');
    expect(window.location.pathname).toBe('/notes/new');
  });

  it('別の人で「戻る」を押しても、前の人が作った原稿を出さない', async () => {
    const entry = await leave();
    window.history.replaceState(entry, '', '/notes/new');
    await open('other');
    expect(doc()).toBe('');
    expect(window.location.pathname).toBe('/notes/new');
  });
});

it('新しいノートの画面で作ったノートを、離れている間にゴミ箱へ移していたら、「戻る」で来たときにそのノートの画面を開き直す', async () => {
  window.history.replaceState(null, '', '/notes/new');
  const show = (shown: boolean) =>
    act(async () =>
      root.render(
        <WithMessages>
          <Activity mode={shown ? 'visible' : 'hidden'}>
            <NoteEditor note={null} editorMode="source" fileMaxMib={100} userId="u" />
          </Activity>
        </WithMessages>,
      ),
    );
  await show(true);
  api.create.mockImplementation(accept);
  await write('新しいメモ');
  // 離れると、すぐ保存してノートができる
  await show(false);
  expect(api.create).toHaveBeenCalledOnce();
  rememberTrashed(server.id);
  await show(true);
  expect(router.replace).toHaveBeenCalledWith(`/notes/${server.id}/edit`);
  window.history.replaceState(null, '', '/');
});

it('開いたままページを読み直して、届いた下書きが別の値になっても、下書きを読み直さない', async () => {
  await page(server);
  await page({ ...server });
  expect(api.getDraft).not.toHaveBeenCalled();
});

describe('食い違いのまま、ほかの画面がさらに書いた', () => {
  const writeElsewhere = (added: string) => {
    server = { ...server, markdown: server.markdown + added, version: server.version + 1 };
  };
  const conflict = () =>
    new ORPCError('CONFLICT', { defined: true, status: 409, data: { current: server } });
  /** 書いて食い違ったあと、ほかの画面がさらに書く */
  const disagree = async () => {
    await page(server);
    writeElsewhere(' R1');
    api.update.mockRejectedValueOnce(conflict());
    await write(' A');
    await page(server, false);
    writeElsewhere(' R2');
    api.update.mockImplementation(accept);
  };

  it('別の下書きに保存するときにログインが切れたら、手元の原稿を残してログインへのリンクを出す', async () => {
    await disagree();
    await page(server);
    api.create.mockRejectedValueOnce(new ORPCError('UNAUTHORIZED', { defined: true, status: 401 }));
    await press('別の下書きに保存');
    expect(doc()).toBe('一 A');
    expect(document.body.textContent).toContain('別の下書きに保存できませんでした');
    expect(document.querySelector('[role=alert] a[href="/login"]')?.getAttribute('target')).toBe(
      '_blank',
    );
    await press('最新の内容を読み込む');
  });

  it('戻ってきたら、いまの内容との差を出す', async () => {
    await disagree();
    await page(server);
    expect(doc()).toBe('一 A');
    expect(document.querySelector('[role=alert]')?.textContent).toContain('一 R1 R2');
    await press('最新の内容を読み込む');
  });

  it('「最新の内容を読み込む」は、押したときに読み直した内容を入れて、保存済みにする', async () => {
    await disagree();
    await page(server);
    writeElsewhere(' R3');
    await press('最新の内容を読み込む');
    expect(doc()).toBe('一 R1 R2 R3');
    expect(status()).toEqual(['保存済み']);
    await write(' B');
    await page(server, false);
    expect(server.markdown).toBe('一 R1 R2 R3 B');
  });

  it('読み直せなければ、手元の原稿を残して、わけを出し、もう一度押せる', async () => {
    await disagree();
    await page(server);
    api.getDraft.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await press('最新の内容を読み込む');
    expect(doc()).toBe('一 A');
    expect(document.querySelector('[role=alert]')?.textContent).toContain(
      '最新の内容を読み込めませんでした',
    );
    await press('最新の内容を読み込む');
    expect(doc()).toBe('一 R1 R2');
  });
});

describe('添付を送っている間に、ほかのページへ移った', () => {
  let finish: () => Promise<void>;
  beforeEach(() => {
    api.update.mockImplementation(accept);
    api.upload.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () =>
            act(async () =>
              resolve({
                url: '/api/v1/attachments/a-1',
                filename: '資料.zip',
                contentType: 'application/zip',
              }),
            );
        }),
    );
  });
  const LINK = '[資料.zip](/api/v1/attachments/a-1)';

  it('送り終えたら本文に入れて保存し、戻る・進むで来た画面にも出す', async () => {
    await page(server);
    await attach('資料.zip');
    await page(server, false);
    expect(server.markdown).not.toContain('資料');
    await finish();
    expect(server.markdown).toContain(LINK);
    await page(server);
    expect(doc()).toContain(LINK);
    expect(status()).toEqual(['保存済み']);
  });

  it('送り終える前に開き直しても、待っている行を出し、届いたら続きの本文に入れる', async () => {
    const opened = server;
    await page(opened);
    await attach('資料.zip');
    await page(opened, false);
    await reopen(opened);
    expect(document.body.textContent).toContain('資料.zip');
    await write('二');
    await finish();
    expect(doc()).toContain(LINK);
    expect(doc()).toContain('二');
    expect(document.querySelector('ul[aria-label*="添付"]')).toBeNull();
  });

  it('送れなければ、戻った画面で再試行できる', async () => {
    api.upload.mockRejectedValue(new TypeError('Failed to fetch'));
    await page(server);
    await attach('資料.zip');
    await page(server, false);
    await page(server);
    const retry = [...document.querySelectorAll('button')].find(
      (button) => button.textContent === '再試行',
    );
    expect(retry).toBeDefined();
    api.upload.mockResolvedValue({
      url: '/api/v1/attachments/a-1',
      filename: '資料.zip',
      contentType: 'application/zip',
    });
    await act(async () => retry?.click());
    expect(doc()).toContain(LINK);
  });

  it('圏外で送れなかった編集後の写真を、リンクで開き直したあとに自動で送り直しても、残っている元の画像をいまの画面で知らせる', async () => {
    const picture = '![現場](/files/01/a.png)';
    server = { ...server, markdown: `${picture}\n\n${picture}` };
    await page(server);
    await act(async () => parseView(view()));
    await press('画像を編集');
    api.upload.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await act(async () => photo.exported(new File(['x'], '現場.png')));
    await reopen(server);
    api.upload.mockResolvedValueOnce({
      id: 'a-2',
      url: '/files/02/b.png',
      filename: '現場.png',
      contentType: 'image/png',
    });
    await act(async () => window.dispatchEvent(new Event('online')));
    expect(doc()).toBe(`![現場](/files/02/b.png)\n\n${picture}`);
    expect(document.body.textContent).toContain('元画像のパスが本文に 1 か所残っています');
  });

  it('圏外で送れなかった写真を、ほかのページにいる間に通信が戻っても自動で送り直し、本文に 1 枚だけ入れて保存する', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValueOnce(false);
    api.upload.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await page(server);
    await attach('現場.jpg');
    expect(document.body.textContent).toContain('添付は未保存');
    expect(document.body.textContent).toContain('通信の復帰を検知すると、自動で再試行します');
    await page(server, false);
    await act(async () => window.dispatchEvent(new Event('online')));
    expect(api.upload).toHaveBeenCalledTimes(2);
    await finish();
    expect(server.markdown.split(LINK)).toHaveLength(2);
    await page(server);
    expect(status()).toEqual(['保存済み']);
  });

  /** ほかの画面（ほかのタブや端末）が書いて保存した */
  const writeElsewhere = (change: (markdown: string) => string) => {
    server = { ...server, markdown: change(server.markdown), version: server.version + 1 };
  };
  const rows = () =>
    [...document.querySelectorAll('ul[aria-label*="添付"] li')].map((row) => row.textContent);

  it('離れている間にほかの画面で保存されていたら、戻った画面はその本文に合わせ、添付は待ち続けて届いたら入れる', async () => {
    await page(server);
    await attach('資料.zip');
    await page(server, false);
    writeElsewhere((markdown) => `先頭\n${markdown}`);
    await page(server);
    expect(doc()).toBe('先頭\n一');
    expect(rows()).toHaveLength(1);

    await finish();
    expect(doc()).toBe(`先頭\n一\n\n${LINK}`);
    const written = doc();
    await page(server, false);
    expect(server).toMatchObject({ markdown: written, version: 3 });
  });

  it('送れなかった添付が残っていても、開き直したら、ほかの画面で保存した新しい本文を出し、再試行した添付をそこに入れる', async () => {
    api.upload.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await page(server);
    await write('二');
    await attach('資料.zip');
    await page(server, false);
    expect(server).toMatchObject({ markdown: '一二', version: 2 });
    writeElsewhere(() => '一');
    await reopen(server);
    expect(doc()).toBe('一');
    // 文字は保存してあっても、写真が残っていれば「保存済み」とだけは出さない
    expect(document.body.textContent).toContain('添付は未保存');
    expect(status()).not.toContain('保存済み');
    expect(rows()).toHaveLength(1);

    await press('再試行');
    await finish();
    expect(doc()).toBe(`一\n\n${LINK}`);
  });

  it('残した原稿より新しい下書きに合わせるときも、記事の下の「編集する」から開いたら、合わせた本文の末尾に移る', async () => {
    api.upload.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await page(server);
    await attach('資料.zip');
    await page(server, false);
    writeElsewhere((markdown) => `${markdown}二`);
    window.history.replaceState(null, '', '#end');
    await reopen(server);
    expect(doc()).toBe('一二');
    expect(view().state.selection.main.head).toBe(2);

    await press('再試行');
    await finish();
    expect(doc()).toContain(LINK);
  });

  it('残した原稿より新しい下書きに合わせるときも、記事の上の「編集する」から開いたら、前に離れた位置に戻る', async () => {
    server = { ...server, markdown: '一二三' };
    api.upload.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await page(server);
    await attach('資料.zip');
    await act(async () => view().dispatch({ selection: { anchor: 2 } }));
    await page(server, false);
    writeElsewhere((markdown) => `先頭\n${markdown}`);
    await reopen(server);
    expect(doc()).toBe('先頭\n一二三');
    expect(view().state.selection.main.head).toBe(5);
    expect(document.activeElement).toBe(view().contentDOM);

    await press('再試行');
    await finish();
    expect(doc()).toContain(LINK);
  });

  it('図の書き出しを待つ間に離れても、書き出した図を送り、本文に入れて保存する', async () => {
    await page(server);
    await press('図を描く');
    await fromEditor({ event: 'init' });
    await fromEditor({ event: 'autosave', xml: '<mxfile/>' });
    await press('本文に挿入');
    await page(server, false);
    await fromEditor({ event: 'export', data: `data:image/svg+xml;base64,${btoa('<svg/>')}` });
    expect(api.upload).toHaveBeenCalledTimes(1);
    await finish();
    expect(server.markdown).toContain(LINK);
    await page(server);
    expect(doc()).toContain(LINK);
    expect(document.querySelector('[role=dialog]')).toBeNull();
  });

  it('編集した画像の書き出しを待つ間に離れても、書き出した画像を送り、本文の画像を替えて保存する', async () => {
    server = { ...server, markdown: '![画面](/files/01/a.png)' };
    await page(server);
    await act(async () => parseView(view()));
    await press('画像を編集');
    await page(server, false);
    await act(async () => photo.exported(new File(['x'], 'a.png')));
    await finish();
    expect(server.markdown).toBe('![画面](/api/v1/attachments/a-1)');
  });

  it('届くのを待っていたログアウトは、入れた本文を保存してから進む', async () => {
    // 書いた分はすべて保存してある（貼る場所に改行も足さない）
    server = { ...server, markdown: '一\n\n' };
    await page(server);
    await attach('資料.zip');
    const saved = settlePendingSaves(server.id).then((ok) => [ok, server.markdown]);
    await finish();
    expect(await saved).toEqual([true, expect.stringContaining(LINK)]);
  });

  it('食い違って最新の内容を読み込んでも、添付は待ち続けて、読み込んだ本文に入れる', async () => {
    await page(server);
    await attach('資料.zip');
    writeElsewhere(() => '別の本文');
    api.update.mockRejectedValueOnce(
      new ORPCError('CONFLICT', { defined: true, status: 409, data: { current: server } }),
    );
    await write('二');
    await page(server, false);
    await page(server);
    await press('最新の内容を読み込む');
    expect(doc()).toBe('別の本文');
    expect(rows()).toHaveLength(1);
    await finish();
    expect(doc()).toContain(LINK);
  });
});

describe('図・表・画像を直している途中で、ほかのページへ移った', () => {
  const EXPORTED = { event: 'export', data: `data:image/svg+xml;base64,${btoa('<svg/>')}` };
  const LINK = '![図](/files/01/a.svg)';
  beforeEach(() => {
    api.update.mockImplementation(accept);
    api.upload.mockResolvedValue({
      url: '/files/01/a.svg',
      filename: '図.svg',
      contentType: 'image/svg+xml',
    });
  });
  const dialog = () => document.querySelector('[role=dialog]');
  /** 図のエディターの枠を読み込み終えて、枠に開かせた図 */
  const openedDiagram = async () => {
    const frame = document.querySelector('iframe')?.contentWindow;
    if (!frame) throw new Error('図のエディターがない');
    const post = vi.spyOn(frame, 'postMessage').mockImplementation(() => {});
    await fromEditor({ event: 'init' });
    return JSON.parse(String(post.mock.lastCall?.[0]));
  };
  const draw = async (xml: string) => {
    await press('図を描く');
    await openedDiagram();
    await fromEditor({ event: 'autosave', xml });
  };
  const left = () => leftEditors().map(({ id }) => id);

  it('描きかけの図を残し、移った先でも知らせ、閉じる前とログアウトの前に止める', async () => {
    await page(server);
    await draw('<mxfile>1</mxfile>');
    expect(left()).toEqual([]);
    await page(server, false);
    expect(left()).toEqual([server.id]);
    expect(asksBeforeUnload()).toBe(true);
    expect(await settlePendingSaves()).toBe(false);

    await page(server);
    expect(left()).toEqual([]);
    await press('キャンセル');
    await press('破棄する');
  });

  it.each([
    ['「戻る」「進む」で来た', () => page(server)],
    ['開き直した', () => reopen(server)],
  ])(
    '%s画面では、読み込み直した図のエディターに描きかけの図を開かせ、続きを本文に入れられる',
    async (_, back) => {
      server = { ...server, markdown: '一二' };
      await page(server);
      await act(async () => {
        view().contentDOM.focus();
        view().dispatch({ selection: { anchor: 1 } });
      });
      await draw('<mxfile>1</mxfile>');
      await page(server, false);
      await back();
      expect(await openedDiagram()).toMatchObject({ action: 'load', xml: '<mxfile>1</mxfile>' });
      // 続きを描かなくても、そのまま入れられる
      await press('本文に挿入');
      await fromEditor(EXPORTED);
      expect(dialog()).toBeNull();
      // 図のエディターを開いたときのカーソルの場所に入れる
      expect(doc()).toBe(`一${LINK}二`);
      await page(server, false);
      expect(server.markdown).toBe(`一${LINK}二`);
      expect(left()).toEqual([]);
      expect(asksBeforeUnload()).toBe(false);
    },
  );

  it('図を開いただけなら、知らせず、止めない。「戻る」で来たら開いたままにし、開き直したら閉じる', async () => {
    await page(server);
    await press('図を描く');
    await openedDiagram();
    await page(server, false);
    expect(left()).toEqual([]);
    expect(asksBeforeUnload()).toBe(false);
    await page(server);
    expect(await openedDiagram()).toMatchObject({ action: 'load', xml: '' });
    await page(server, false);
    await reopen(server);
    expect(dialog()).toBeNull();
  });

  it('図のエディターから確定やキャンセルのボタンへ移ったら、打っている途中の文字を図に入れさせる', async () => {
    await page(server);
    await press('図を描く');
    const frame = document.querySelector('iframe')?.contentWindow;
    if (!frame) throw new Error('図のエディターがない');
    const post = vi.spyOn(frame, 'postMessage').mockImplementation(() => {});
    const sent = () => post.mock.calls.map(([message]) => JSON.parse(String(message)).action);
    await act(async () => window.dispatchEvent(new Event('focus')));
    // 図を開き終える前は頼まない
    expect(sent()).toEqual([]);
    await fromEditor({ event: 'init' });
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(sent()).toEqual(['load', 'resetEditor']);
    await press('キャンセル');
  });

  describe('図形の文字を打っている途中で、枠の外のボタンをすぐ押した', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const leaveFrame = async () => {
      await press('図を描く');
      await openedDiagram();
      await act(async () => window.dispatchEvent(new Event('focus')));
    };

    it('「キャンセル」は、文字が図に入ったという返事を待ち、捨ててよいかを確かめる', async () => {
      await page(server);
      await leaveFrame();
      await press('キャンセル');
      expect(document.querySelector('[role=alertdialog]')).toBeNull();
      expect(dialog()).not.toBeNull();
      await fromEditor({ event: 'autosave', xml: '<mxfile>1</mxfile>' });
      expect(document.querySelector('[role=alertdialog]')).not.toBeNull();
      await press('破棄する');
    });

    it('返事がなければ（何も変わっていなければ）、確かめずに閉じる', async () => {
      await page(server);
      await leaveFrame();
      await press('キャンセル');
      expect(dialog()).not.toBeNull();
      await act(async () => vi.runOnlyPendingTimers());
      expect(dialog()).toBeNull();
    });

    it('「本文に挿入」は、返事を待ってから書き出す', async () => {
      await page(server);
      await leaveFrame();
      await press('本文に挿入');
      await fromEditor({ event: 'autosave', xml: '<mxfile>1</mxfile>' });
      await fromEditor(EXPORTED);
      expect(dialog()).toBeNull();
      expect(doc()).toContain(LINK);
    });
  });

  it('戻って描きかけを破棄したら、もう知らせず、次に開いても出さない', async () => {
    await page(server);
    await draw('<mxfile>1</mxfile>');
    await page(server, false);
    await page(server);
    await press('キャンセル');
    await press('破棄する');
    expect(dialog()).toBeNull();
    await page(server, false);
    expect(left()).toEqual([]);
    await page(server);
    expect(dialog()).toBeNull();
  });

  it('直しかけの表を残し、離れている間に本文の前が変わっても、開き直した画面でその表に入れられる', async () => {
    server = { ...server, markdown: '| 名前 |\n| --- |\n| 佐藤 |' };
    await page(server);
    await act(async () => parseView(view()));
    await press('表を編集');
    const cell = () => document.querySelectorAll<HTMLTextAreaElement>('[role=dialog] textarea')[1];
    await act(async () => {
      const input = cell();
      if (!input) throw new Error('セルがない');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        input,
        '鈴木',
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page(server, false);
    expect(left()).toEqual([server.id]);
    expect(asksBeforeUnload()).toBe(true);
    server = { ...server, markdown: `先頭\n\n${server.markdown}`, version: server.version + 1 };

    await reopen(server);
    expect(cell()?.value).toBe('鈴木');
    await press('変更を反映');
    expect(dialog()).toBeNull();
    expect(doc()).toBe('先頭\n\n| 名前 |\n| --- |\n| 鈴木 |');
    await page(server, false);
    expect(left()).toEqual([]);
  });

  it('離れている間に本文の上と下の両方が変わっても、図のエディターを開いたときの場所に図を入れる', async () => {
    server = { ...server, markdown: '上\n\n間\n\n下' };
    await page(server);
    await act(async () => {
      view().contentDOM.focus();
      view().dispatch({ selection: { anchor: 4 } });
    });
    await draw('<mxfile>1</mxfile>');
    await page(server, false);
    server = { ...server, markdown: '上の行\n\n間\n\n下の行', version: server.version + 1 };
    await reopen(server);
    await openedDiagram();
    await press('本文に挿入');
    await fromEditor(EXPORTED);
    expect(doc()).toBe(`上の行\n\n間${LINK}\n\n下の行`);
    await page(server, false);
  });

  it('書き出しを待つ間に離れて戻り、破棄したら、前の書き出しが届いても本文に入れない', async () => {
    server = { ...server, markdown: '![画面](/files/01/a.png)' };
    await page(server);
    await act(async () => parseView(view()));
    await press('画像を編集');
    await act(async () => photo.edit({ edits: [{ tool: 'rect' }], undone: [] }));
    const before = photo.exported;
    await page(server, false);
    await page(server);
    await act(async () => photo.close());
    await act(async () => before(new File(['x'], 'a.png')));
    expect(api.upload).not.toHaveBeenCalled();
  });

  it('画像の編集しかけを残し、開き直した画面で続きから本文の画像を替えられる', async () => {
    server = { ...server, markdown: '![画面](/files/01/a.png)' };
    await page(server);
    await act(async () => parseView(view()));
    await press('画像を編集');
    expect(photo.opened).toBeNull();
    const history = { edits: [{ tool: 'rect' }], undone: [] };
    await act(async () => photo.edit(history));
    await page(server, false);
    expect(left()).toEqual([server.id]);
    expect(asksBeforeUnload()).toBe(true);

    await reopen(server);
    expect(photo.opened).toEqual(history);
    await act(async () => photo.exported(new File(['x'], 'a.png')));
    expect(doc()).toBe('![画面](/files/01/a.svg)');
    await page(server, false);
    expect(left()).toEqual([]);
  });
});
