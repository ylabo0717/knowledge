// @vitest-environment jsdom
import { me, otherUser, WRITER_HEADER } from '@knowledge/contract';
import { EditorView } from 'codemirror';
import { act } from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ bfcacheId: 'a', refresh: () => {}, replace: () => {} }),
  usePathname: () => '/notes/new',
}));
// リンクで開いたことにする（jsdom には Navigation API がない）
vi.mock('../new-note-link', () => ({
  arrival: { current: () => 'push', opened: () => {} },
  useNewNoteOpens: () => 0,
}));

import { WithMessages } from '../../i18n/testing';
import type { NoteDraft } from '../../lib/api';
import { failImageUpload, startImageUploads } from '../../lib/pending-images';
import { settlePendingSaves } from '../../lib/pending-saves';
import { beginSignInCheck, writerSignedIn } from '../../lib/signed-in';
import { note as scenarioNote } from '../../lib/testing/autosave-scenario';
import { parseView } from '../../lib/testing/parsed-state';
import { showPopoversInJsdom } from '../../lib/testing/shown-popovers';
import { NoteEditor } from './note-editor';

const ME = me.parse({
  id: '0197f000-0000-7000-8000-00000000000a',
  handle: 'alice',
  timeZone: 'Asia/Tokyo',
  displayName: 'Alice',
  disabled: false,
  role: 'member',
  profileConfirmed: true,
  siteGuideSeen: true,
  editorMode: null,
  locale: null,
  defaultEditorMode: 'live',
  fileMaxMib: 100,
  notificationMails: {
    published: 'all',
    comment: true,
    reply: true,
    mention: true,
    shared: true,
    invited: true,
    like: true,
    link: true,
    weekly: true,
  },
  introduction: { affiliation: '', bio: '', interests: [], interestsUpdatedAt: null },
});
const asksWho = (input: Request) => new URL(input.url).pathname.endsWith('/me');

const pageOf = (userId: string, note: NoteDraft | null = null, dailyDate?: string) => (
  <WithMessages>
    <NoteEditor
      note={note}
      title=""
      editorMode="live"
      fileMaxMib={100}
      userId={userId}
      {...(dailyDate ? { dailyDate } : {})}
    />
  </WithMessages>
);
const page = pageOf(ME.id);
const otherId = '0197f000-0000-7000-8000-00000000000b';
const openAsOther = () =>
  act(async () => {
    writerSignedIn(otherId, true);
    root.render(pageOf(otherId));
  });
const title = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="タイトル"]');
const body = () => document.querySelector<HTMLElement>('.cm-content');
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === name);

let root: Root;
let container: HTMLElement;
beforeEach(() => {
  writerSignedIn(ME.id, true);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  // jsdom にはない
  Element.prototype.checkVisibility ??= () => false;
  // jsdom は文字の位置を測れない
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  // UI SDK は、浮く面（ポップオーバー）を出せないブラウザーでだけ面を body へ移す。jsdom は出せないので、サーバーの HTML と食い違わないよう、出せることにする
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  // サーバーの HTML が先に画面に出る。画面の処理はまだ動いていない
  container = document.createElement('div');
  container.innerHTML = renderToString(page);
  document.body.append(container);
});
afterEach(async () => {
  // 保存できていない入力は、画面を閉じても残り、新しいノートを開き直すと続きになる。次のテストに持ち越さないよう、保存し終える
  vi.stubGlobal('fetch', acceptNote);
  await act(async () => root.unmount());
  expect(await settlePendingSaves()).toBe(true);
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const start = () =>
  act(async () => {
    root = hydrateRoot(container, page);
  });
const saved = {
  trashScope: 'a'.repeat(64),
  id: '0197f000-0000-7000-8000-000000000001',
  visibility: 'public',
  version: 2,
  publishedRevision: null,
  readers: [],
  coEditors: [],
  editing: null,
  hasUnpublishedChanges: true,
  hasUnpublishedAgentEdits: false,
  relationIds: [],
  relationsChanged: false,
  createdByType: 'human',
  lastEditedByType: 'human',
  acceptsComments: true,
  secrets: { findings: [], complete: true },
  updatedAt: '2026-12-24T10:00:00+09:00',
} satisfies Partial<NoteDraft>;
/** 送ったノートを、そのまま保存したと応える API。別の人がログインしたあとのログアウトでは、いまの人を聞かれる */
const acceptNote = async (input: Request) =>
  asksWho(input)
    ? Response.json(ME)
    : Response.json(
        {
          ...(await input.json()),
          ...saved,
        },
        { status: input.method === 'POST' ? 201 : 200 },
      );

it('公開中のバージョンから変えていなければ、公開の状態は公開先の文にだけ出し、指定読者も共同編集者もいなければ「確定済み」と書く', async () => {
  const note: NoteDraft = {
    ...saved,
    title: '手順書',
    tags: [],
    emoji: null,
    aiGenerated: false,
    markdown: '本文',
    visibility: 'restricted',
    publishedRevision: 1,
    hasUnpublishedChanges: false,
    relationIds: [],
    relationsChanged: false,
  };
  await start();
  await act(async () => root.render(pageOf(ME.id, note)));
  expect(container.textContent?.match(/確定済み|公開済み|公開中/g)).toEqual(['確定済み']);
});

it.each([true, false])(
  'AI が直接変えた下書きを開くと、「AI が編集」の印を出す（%s）',
  async (edited) => {
    const note: NoteDraft = {
      ...saved,
      title: '手順書',
      tags: [],
      emoji: null,
      aiGenerated: false,
      markdown: '本文',
      hasUnpublishedAgentEdits: edited,
    };
    await start();
    await act(async () => root.render(pageOf(ME.id, note)));
    expect(container.textContent?.includes('AI が編集')).toBe(edited);
  },
);

it('日付をまたいだ空のメモでは開いた日付を選んで確認を閉じられる', async () => {
  vi.setSystemTime('2026-12-21T14:59:00Z');
  try {
    await start();
    await act(async () => root.render(pageOf(ME.id, null, '2026-12-21')));
    const choice = () => button('2026-12-21 のメモに書く');
    expect(choice()).toBeUndefined();
    vi.setSystemTime('2026-12-21T15:00:00Z');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const previous = choice();
    expect(previous, '開いた日のメモを選ぶボタン').toBeDefined();
    await act(async () => previous?.click());
    expect(choice()).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

describe('新しいノートの書く画面を PC で開いたとき', () => {
  it('どの欄も選んでいなければ、本文にカーソルを置く', async () => {
    await start();
    expect(body()).not.toBeNull();
    expect(document.activeElement).toBe(body());
  });

  it('本文の欄には、本文の案内と「見出し」のメニューを出す', async () => {
    await start();
    expect(document.querySelector('.cm-placeholder')?.textContent).toBe('本文を Markdown で書く');
    const buttons = [...document.querySelectorAll('button')].map((b) => b.textContent);
    expect(buttons).toContain('見出し');
  });

  describe('本文の検索', () => {
    const press = (name: string) =>
      act(async () => {
        const found = button(name);
        if (found === undefined) throw new Error(`「${name}」のボタンがない`);
        found.click();
      });
    it('本文の上の行の「検索」で、本文の検索の欄を開く', async () => {
      await start();
      await press('検索');
      expect(document.activeElement?.getAttribute('aria-label')).toBe('検索する文字');
    });

    it('「プレビュー」のタブでは「検索」を出さず、「書く」に戻ると出す', async () => {
      await start();
      expect(button('検索')).toBeDefined();
      await press('プレビュー');
      expect(button('検索')).toBeUndefined();
      await press('書く');
      expect(button('検索')).toBeDefined();
    });

    it('「見出し」で移った先が、開いている検索の欄の下に隠れない', async () => {
      const frames: FrameRequestCallback[] = [];
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
        frames.push(callback),
      );
      const scrolled = vi.fn();
      vi.stubGlobal('scrollBy', scrolled);
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
        this: HTMLElement,
      ) {
        return this.classList.contains('cm-panels-top') ? 50 : 0;
      });
      await start();
      const bar = document.querySelector<HTMLElement>('[data-body-bar]') as HTMLElement;
      bar.style.top = '0px';
      const view = EditorView.findFromDOM(body() as HTMLElement) as EditorView;
      await act(async () => view.dispatch({ changes: { from: 0, insert: '# 猫\n\n本文' } }));
      /** 「見出し」から移り、ページを送った量を返す */
      const jump = async () => {
        scrolled.mockClear();
        await press('見出し');
        await act(async () => document.querySelector<HTMLElement>('[role="menuitem"]')?.click());
        await act(async () => {
          while (frames.length > 0) frames.shift()?.(0);
        });
        return scrolled.mock.lastCall?.[1];
      };
      const closed = await jump();
      expect(closed).toBeTypeOf('number');
      expect(closed).not.toBeNaN();
      await press('検索');
      expect(await jump()).toBe(closed - 50);
    });
  });

  it('構文を読むのに時間がかかる長い本文でも、「見出し」に終わりまでの見出しを出す', async () => {
    await start();
    // 見るたびに 1 分進む時計。時間で区切って構文を読む処理は、少し読んだだけで時間切れになる
    let now = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 60_000));
    // エディターが開いたときに読むのは、初めの 3,000 文字まで
    const markdown = `# 初め\n\n${'段落の文。\n\n'.repeat(5_000)}# 終わり`;
    const note = { ...saved, title: '', tags: [], emoji: null, aiGenerated: false, markdown };
    await act(async () => root.render(pageOf(ME.id, note)));
    await act(async () => button('見出し')?.click());
    const items = [...document.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent);
    expect(items).toEqual(['初め1 行目', '終わり10003 行目']);
  });

  it('書く画面の外（ヘッダーの検索など）にカーソルが残っていても、本文に移す', async () => {
    const search = document.createElement('input');
    document.body.prepend(search);
    search.focus();
    await start();
    expect(document.activeElement).toBe(body());
    search.remove();
  });

  it('画面の処理が動き出す前に題を選んでいたら、カーソルを題から動かさない', async () => {
    title()?.focus();
    expect(document.activeElement).toBe(title());
    await start();
    expect(body()).not.toBeNull();
    expect(document.activeElement).toBe(title());
  });
});

describe('書いている間の自動保存', () => {
  /** API への要求。送っても応答を受け取れない（通信が切れている） */
  const requests: string[] = [];
  beforeEach(() => {
    vi.useFakeTimers();
    requests.length = 0;
    vi.stubGlobal('fetch', async (input: Request | string | URL) => {
      requests.push(new URL(input instanceof Request ? input.url : input, location.href).pathname);
      throw new TypeError('Failed to fetch');
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const creations = () => requests.filter((path) => path.endsWith('/notes')).length;
  const type = (value: string) =>
    act(async () => {
      const field = title();
      if (field === null) return;
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set?.call(
        field,
        value,
      );
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

  it('AI 生成はスイッチで選んで保存し、目安は「?」の説明として読める', async () => {
    const saves: unknown[] = [];
    vi.stubGlobal('fetch', async (input: Request) => {
      if (!asksWho(input)) saves.push((await input.clone().json()).aiGenerated);
      return acceptNote(input);
    });
    await start();
    await act(async () =>
      root.render(
        pageOf(ME.id, {
          ...saved,
          title: '手順書',
          tags: [],
          emoji: null,
          aiGenerated: false,
          markdown: '本文',
        }),
      ),
    );
    const toggle = container.querySelector<HTMLElement>('[role=switch]');
    expect(toggle?.closest('label')?.textContent).toBe('AI 生成（自己申告）');
    const help = container.querySelector('button[aria-label="AI 生成の説明"]');
    const hint = document.getElementById(help?.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toContain('AI が本文の半分以上を書いたときにオンにします');
    await act(async () => toggle?.click());
    expect(toggle?.getAttribute('aria-checked')).toBe('true');
    await pass(1500);
    expect(saves).toEqual([true]);
  });

  const compose = (field: Element, event: 'compositionstart' | 'compositionend') =>
    act(async () => {
      field.dispatchEvent(new CompositionEvent(event, { bubbles: true }));
    });

  const recordTitles = async (holdUpdate?: Promise<void>) => {
    await start();
    const field = title();
    if (!field) throw new Error('題の欄がない');
    const sent: { title: string; keepalive: boolean }[] = [];
    vi.stubGlobal('fetch', async (input: Request, init?: RequestInit) => {
      const request = new Request(input, init);
      sent.push({ title: (await request.clone().json()).title, keepalive: request.keepalive });
      if (request.method === 'PATCH') await holdUpdate;
      return acceptNote(request);
    });
    return { field, sent };
  };

  it('題の変換中は前の入力の保存も待ち、変換を確定した題を送る', async () => {
    const { field, sent } = await recordTitles();
    await type('申請');
    await pass(1000);
    await compose(field, 'compositionstart');
    await type('申請しょ');
    await pass(10000);
    expect(sent).toEqual([]);
    await type('申請書');
    await compose(field, 'compositionend');
    await pass(0);
    expect(sent).toEqual([{ title: '申請書', keepalive: false }]);
  });

  const hide = async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
  };

  it.each([false, true])(
    '変換中にアプリを切り替えたら入力を残す（先にフォーカスが外れる: %s）',
    async (blur) => {
      const { field, sent } = await recordTitles();
      field.focus();
      await compose(field, 'compositionstart');
      await type('report');
      if (blur) await act(async () => field.blur());
      await hide();
      expect(sent).toEqual([{ title: 'report', keepalive: true }]);
    },
  );

  it('保存の応答を待つ間に変換を始めて画面を隠したら、応答のあとに続きを送る', async () => {
    let release = () => {};
    const first = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { field, sent } = await recordTitles(first);
    await type('申');
    await pass(1500);
    sent.length = 0;
    await type('申請');
    await pass(1500);
    await compose(field, 'compositionstart');
    await type('申請しょ');
    await hide();
    expect(sent).toEqual([{ title: '申請', keepalive: false }]);
    await act(async () => release());
    await pass(0);
    expect(sent).toEqual([
      { title: '申請', keepalive: false },
      { title: '申請しょ', keepalive: true },
    ]);
  });

  it('非表示になったとき、keepalive の上限を超える本文は通常の要求で保存する', async () => {
    const { field, sent } = await recordTitles();
    const view = EditorView.findFromDOM(body() as HTMLElement) as EditorView;
    await act(async () => view.dispatch({ changes: { from: 0, insert: 'あ'.repeat(22000) } }));
    await compose(field, 'compositionstart');
    await type('report');
    await hide();
    expect(sent).toEqual([{ title: 'report', keepalive: false }]);
  });

  it('本文の変換を取り消したら、読みを送らず、その後の入力を保存する', async () => {
    await start();
    const field = body();
    const view = field && EditorView.findFromDOM(field as HTMLElement);
    if (!view) throw new Error('本文の欄がない');
    const write = (insert: string) =>
      act(async () => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert } }));
    await compose(field, 'compositionstart');
    await write('よみ');
    await pass(2000);
    expect(creations()).toBe(0);
    await write('');
    await compose(field, 'compositionend');
    await pass(2000);
    expect(creations()).toBe(0);
    await write('本文');
    await pass(1500);
    expect(creations()).toBe(1);
  });

  it('手を止めずに打ち続けていても、10 秒で保存する', async () => {
    await start();
    for (let second = 1; second <= 9; second++) {
      await type('あ'.repeat(second));
      await pass(1000);
    }
    expect(creations()).toBe(0);
    await type('あ'.repeat(10));
    await pass(1000);
    expect(creations()).toBe(1);
  });

  it('Ctrl+S ですぐ保存し、ブラウザーの「ページを保存」は開かせない', async () => {
    await start();
    await type('手順書');
    const key = new KeyboardEvent('keydown', {
      key: 's',
      code: 'KeyS',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      title()?.dispatchEvent(key);
    });
    expect(key.defaultPrevented).toBe(true);
    expect(creations()).toBe(1);
  });

  it('未保存の表示から原稿を控えて、同じ行で再試行できる。別の利用者には残さない', async () => {
    await start();
    const view = EditorView.findFromDOM(body() ?? document.body);
    const markdown = Array.from({ length: 72 }, (_, i) => `点検${i + 1}`).join('\n');
    const anchor = markdown.indexOf('点検69') + 4;
    await act(async () =>
      view?.dispatch({ changes: { from: 0, insert: markdown }, selection: { anchor } }),
    );
    await pass(1500);
    const writeText = vi.fn(async (_: string) => {});
    vi.stubGlobal('navigator', {
      platform: navigator.platform,
      userAgent: navigator.userAgent,
      clipboard: { writeText },
    });
    await act(async () => button('保存できていません')?.click());
    await pass(500);
    const press = (name: string) =>
      act(async () =>
        [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')]
          .find((b) => b.textContent === name)
          ?.click(),
      );
    await press('手元の原稿をコピー');
    expect(writeText.mock.calls[0]?.[0]).toContain(markdown);
    await press('再試行');
    await pass(0);
    expect(creations()).toBe(2);
    expect(view?.state.selection.main.head).toBe(anchor);
    expect(document.activeElement).toBe(body());
    await openAsOther();
    expect(EditorView.findFromDOM(body() ?? document.body)?.state.doc.toString()).toBe('');
  });

  it('ログインが切れて自動保存が止まったら、原稿を残して別のタブでログインできる', async () => {
    await start();
    vi.stubGlobal('fetch', async () =>
      Response.json(
        { type: 'about:blank', code: 'UNAUTHORIZED', status: 401, title: 'ログインが必要です' },
        { status: 401, headers: { 'content-type': 'application/problem+json' } },
      ),
    );
    await type('作業中の手順書');
    await pass(1500);
    expect(document.body.textContent).toContain('保存が止まりました');
    const link = document.querySelector('a[href="/login"]');
    expect(link?.textContent).toBe('ログインの画面を開く');
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toContain('noopener');
    expect(title()?.value).toBe('作業中の手順書');
  });

  it('通信が切れて保存できなかった原稿を、通信が戻ったら保存し直す', async () => {
    await start();
    await type('手順書');
    await pass(1500);
    expect(creations()).toBe(1);
    expect(document.body.textContent).toContain('保存できていません');
    expect(document.body.textContent).toContain('戻ると自動で保存します');
    expect(document.querySelector('a[href="/login"]')).toBeNull();
    await act(async () => button('保存できていません')?.click());
    await pass(500);
    expect(document.querySelector('[role=dialog]')).not.toBeNull();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const created = vi.fn(acceptNote);
    vi.stubGlobal('fetch', created);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    await pass(0);
    expect(document.activeElement).toBe(body());
    await pass(5000);
    expect(created.mock.calls.filter(([input]) => input.method === 'POST')).toHaveLength(1);
    expect(new URL(created.mock.calls[0]?.[0].url ?? '').pathname).toBe('/api/v1/notes');
    expect(document.body.textContent).toContain('保存済み');
  });

  it('追記直後にゴミ箱へ移すと、保存を待って応答の版と画面の公開版を送る', async () => {
    await start();
    const sent: (string | null)[] = [];
    vi.stubGlobal('fetch', async (input: Request, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.method === 'DELETE') {
        sent.push(request.headers.get('if-match'));
        return new Response(null, { status: 500 });
      }
      if (request.method === 'PATCH')
        return Response.json({ ...(await request.json()), ...saved, version: 3 });
      return acceptNote(request);
    });
    await type('手順書');
    await pass(1500);
    await type('手順書の追記');
    await act(async () => button('ゴミ箱に移す')?.click());
    expect(sent).toEqual([`"3:0:${'a'.repeat(64)}"`]);
  });

  it('ゴミ箱へ移している間は、題・タグ・本文に打たせない（移したノートには保存できず、打った分が消える）', async () => {
    await start();
    vi.stubGlobal('fetch', acceptNote);
    await type('手順書');
    await pass(1500);
    let refuse = () => {};
    vi.stubGlobal(
      'fetch',
      () =>
        new Promise((_, reject) => {
          refuse = () => reject(new TypeError('Failed to fetch'));
        }),
    );
    const locked = () => ({
      title: title()?.readOnly,
      tags: button('タグ')?.getAttribute('aria-disabled') === 'true',
      body: body()?.getAttribute('contenteditable') === 'false',
    });
    expect(locked()).toEqual({ title: false, tags: false, body: false });
    await act(async () => button('ゴミ箱に移す')?.click());
    expect(locked()).toEqual({ title: true, tags: true, body: true });
    // 移せなかったら、続きを書ける
    await act(async () => refuse());
    expect(locked()).toEqual({ title: false, tags: false, body: false });
  });

  it('別の人での保存を断られたら原稿を隠し、書いた本人が戻ったときだけ入力を復元する', async () => {
    await start();
    const earlierCheck = beginSignInCheck();
    document.title = '異動の相談を編集 | knowledge';
    const refused = vi.fn(
      async (_: Request) =>
        new Response(JSON.stringify({ type: 'about:blank', ...otherUser, title: 'x' }), {
          status: otherUser.status,
          headers: { 'content-type': 'application/problem+json' },
        }),
    );
    vi.stubGlobal('fetch', refused);
    await type('異動の相談');
    const view = EditorView.findFromDOM(body() ?? document.body);
    await act(async () => view?.dispatch({ changes: { from: 0, insert: '相談の本文' } }));
    await pass(1500);
    expect(refused.mock.calls[0]?.[0].headers.get(WRITER_HEADER)).toBe(ME.id);
    expect(document.body.textContent).toContain('ログイン中のユーザーが変わったため');
    expect(title()).toBeNull();
    expect(body()).toBeNull();
    expect(document.title).toBe('knowledge');
    expect(document.body.textContent).not.toContain('相談の本文');
    expect(button('手元の原稿をコピー')).toBeUndefined();

    // 通信が戻らなくても、別の人のままでも、再試行で原稿を見せない
    const retry = () => act(async () => button('再試行')?.click());
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    await retry();
    expect(title()).toBeNull();
    const other = vi.fn(async (_input: Request) => Response.json({ ...ME, id: otherId }));
    vi.stubGlobal('fetch', other);
    await retry();
    expect(other.mock.calls.map(([input]) => asksWho(input))).toEqual([true]);
    await act(async () => writerSignedIn(ME.id, true, earlierCheck));
    await pass(10000);
    expect(document.title).toBe('knowledge');
    expect(button('手元の原稿をコピー')).toBeUndefined();
    expect(other).toHaveBeenCalledTimes(1);
    expect(title()).toBeNull();
    expect(body()).toBeNull();
    vi.stubGlobal('fetch', acceptNote);
    await retry();
    expect(title()?.value).toBe('異動の相談');
    expect(body()?.textContent).toContain('相談の本文');
    expect(document.title).toBe('異動の相談を編集 | knowledge');

    // 別の人に切り替われば、離れるときの保存も断られる。次の人には空の欄を出す
    vi.stubGlobal('fetch', refused);
    await openAsOther();
    expect(title()?.value).toBe('');
  });
});

describe('題の欄', () => {
  const enter = (init: KeyboardEventInit = {}) =>
    act(async () => {
      title()?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }),
      );
    });

  it('Enter で本文へ移り、日本語の変換を確定する Enter では移らない', async () => {
    await start();
    title()?.focus();
    await enter({ isComposing: true });
    expect(document.activeElement).toBe(title());
    await enter();
    expect(document.activeElement).toBe(body());
  });

  /** 題の欄の値を書き換え、カーソルを caret に置く */
  const type = (value: string, caret: number) =>
    act(async () => {
      const field = title();
      if (field === null) return;
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set?.call(
        field,
        value,
      );
      field.setSelectionRange(caret, caret);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });

  it('保存できない文字（NUL と、絵文字の片方だけの文字）を貼り付けても、取り除いて入れる', async () => {
    await start();
    await type('手順\0書\ud83dの案', 5);
    expect(title()?.value).toBe('手順書の案');
    expect(title()?.selectionStart).toBe('手順書'.length);
  });

  it('改行を貼り付けても、空白にして 1 行のまま、カーソルの位置に入れる', async () => {
    await start();
    await type('リリース\n手順書', 5);
    expect(title()?.value).toBe('リリース 手順書');
    // 続けて打てるよう、カーソルは入れた所に残す
    expect(title()?.selectionStart).toBe('リリース '.length);
  });
});

describe('公開のボタン', () => {
  const ctrlEnter = () =>
    new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });

  it('長い本文の途中からでも押せるよう、本文を送っても上に残る行に 1 つだけ置く', async () => {
    await start();
    const buttons = [...document.querySelectorAll('button')].filter(
      (b) => b.textContent === '公開設定へ',
    );
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.closest('[data-body-bar]')).not.toBeNull();
  });

  it.each([
    ['本文', body],
    ['題', title],
    ['空のタグの欄', () => document.querySelector<HTMLElement>('input[aria-label="タグ"]')],
  ])('%s で Ctrl+Enter を押すと、改行を入れずに公開の確認を開く', async (_, field) => {
    vi.stubGlobal('fetch', acceptNote);
    showPopoversInJsdom();
    await start();
    const view = EditorView.findFromDOM(document.querySelector('.cm-editor') as HTMLElement);
    await act(async () => view?.dispatch({ changes: { from: 0, insert: '手順' } }));
    await act(async () =>
      document.querySelector<HTMLElement>('button[aria-label="タグを追加"]')?.click(),
    );
    const key = ctrlEnter();
    await act(async () => {
      field()?.focus();
      field()?.dispatchEvent(key);
    });
    expect(key.defaultPrevented).toBe(true);
    expect(view?.state.doc.toString()).toBe('手順');
    expect(document.querySelector('[role=dialog]')?.textContent).toContain('公開設定');
  });

  it('置換の欄で Ctrl+Enter を押すと、本文を置き換えずに公開の確認を開く', async () => {
    vi.stubGlobal('fetch', acceptNote);
    showPopoversInJsdom();
    await start();
    const view = EditorView.findFromDOM(document.querySelector('.cm-editor') as HTMLElement);
    await act(async () =>
      view?.dispatch({ changes: { from: 0, insert: '手順' }, selection: { anchor: 0, head: 2 } }),
    );
    await act(async () => button('検索')?.click());
    await act(async () => button('置換欄を開く')?.click());
    const field = document.querySelector<HTMLElement>('input[aria-label="置換後の文字"]');
    await act(async () => {
      field?.focus();
      field?.dispatchEvent(ctrlEnter());
    });
    expect(view?.state.doc.toString()).toBe('手順');
    expect(document.querySelector('[role=dialog]')?.textContent).toContain('公開設定');
  });

  it('リンクの上の Ctrl+Enter は、新しいタブで開くブラウザーの操作のまま残す', async () => {
    vi.stubGlobal('fetch', acceptNote);
    await start();
    const view = EditorView.findFromDOM(document.querySelector('.cm-editor') as HTMLElement);
    await act(async () => view?.dispatch({ changes: { from: 0, insert: '手順' } }));
    const link = document.body.appendChild(document.createElement('a'));
    link.href = '/notes';
    const key = ctrlEnter();
    await act(async () => {
      link.focus();
      link.dispatchEvent(key);
    });
    link.remove();
    expect(key.defaultPrevented).toBe(false);
    expect(document.querySelector('[role=dialog]')).toBeNull();
  });

  it('タスクの行に入っても、公開のボタンがある行には何も足さず、本文の右に完了のボタンを出す', async () => {
    vi.stubGlobal('fetch', acceptNote);
    await start();
    const view = EditorView.findFromDOM(document.querySelector('.cm-editor') as HTMLElement);
    if (view === null) throw new Error('エディターがない');
    const bar = document.querySelector('[data-body-bar]');
    await act(async () => view.dispatch({ changes: { from: 0, insert: '手順\n- [ ] 確認' } }));
    const before = bar?.querySelectorAll('button').length;
    await act(async () => {
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      parseView(view);
    });
    expect(button('2 行目を完了')?.title).toContain('下書きに保存します。');
    expect(bar?.querySelectorAll('button')).toHaveLength(before ?? 0);
  });
});

it('公開先がほかの画面で変わって公開できなかったら、確認を閉じてから、本文の上に残る行ではなく上の知らせに出す', async () => {
  const current = { ...scenarioNote(3, '手順'), id: saved.id, visibility: 'private' };
  vi.stubGlobal('fetch', async (input: Request) =>
    input.url.endsWith('/publish')
      ? Response.json(
          {
            code: 'PUBLISH_TARGET_CHANGED',
            status: 409,
            title: '公開先が変わりました',
            data: { current },
          },
          { status: 409, headers: { 'content-type': 'application/problem+json' } },
        )
      : input.url.endsWith('/preview')
        ? Response.json({ html: '<p>手順</p>', mentions: [] })
        : acceptNote(input),
  );
  showPopoversInJsdom();
  await start();
  const view = EditorView.findFromDOM(document.querySelector('.cm-editor') as HTMLElement);
  await act(async () => view?.dispatch({ changes: { from: 0, insert: '手順' } }));
  await act(async () => button('公開設定へ')?.click());
  await act(async () => button('全員に公開')?.click());
  const notice = () =>
    [...document.querySelectorAll('[role=alert]')].find((a) =>
      a.textContent?.includes('ほかの画面で公開先か'),
    );
  // 確認を開いている間は、確認の中だけで知らせる
  expect(document.querySelector('[role=dialog] [role=alert]')).not.toBeNull();
  expect(notice()).toBeUndefined();
  await act(async () => button('キャンセル')?.click());
  expect(notice()).toBeDefined();
  expect(notice()?.closest('[data-body-bar]')).toBeNull();
});

it('本文の上に残る行の高さが変わったら、下についてくるものが使う下端も変える', async () => {
  const resized: { bar: () => void } = { bar: () => {} };
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: () => void) {}
      observe(target: Element) {
        if (target.matches('[data-body-bar]')) resized.bar = this.callback;
      }
      unobserve() {}
      disconnect() {}
    },
  );
  await start();
  const bar = document.querySelector('[data-body-bar]') as HTMLElement;
  bar.style.top = '70px';
  let height = 40;
  Object.defineProperty(bar, 'offsetHeight', { get: () => height });
  const bottom = () =>
    document
      .querySelector('.cm-editor')
      ?.closest<HTMLElement>('[style*="--body-bar-bottom"]')
      ?.style.getPropertyValue('--body-bar-bottom');
  resized.bar();
  expect(bottom()).toBe('110px');
  height = 80;
  resized.bar();
  expect(bottom()).toBe('150px');
});

describe('本文のリスト', () => {
  it.each([
    ['- a\n- ', '- a'],
    ['- [ ] a\n- [ ] ', '- [ ] a'],
    ['1. a\n2. ', '1. a'],
  ])('%j の空の項目で Enter を押すと、リストを終える', async (input, kept) => {
    await start();
    const content = document.querySelector<HTMLElement>('.cm-content');
    const view = content && EditorView.findFromDOM(content);
    if (!view) throw new Error('エディターがない');
    await act(async () => {
      view.dispatch({ changes: { from: 0, insert: input }, selection: { anchor: input.length } });
      parseView(view);
      content.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          keyCode: 13,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(view.state.doc.toString()).toBe(`${kept}\n`);
  });
});

it('送れなかった添付があれば、公開のボタンの下のわけから、プレビューを開いていてもその添付の行へ 1 回で移れる', async () => {
  vi.stubGlobal('fetch', acceptNote);
  await start();
  const view = EditorView.findFromDOM(document.querySelector('.cm-editor') as HTMLElement);
  if (view === null) throw new Error('エディターがない');
  await act(async () => {
    view.dispatch({ changes: { from: 0, insert: '手順' } });
    view.dispatch(startImageUploads(['a', 'b'], 2, 2, 'input'));
  });
  expect(button('失敗した添付へ移動')).toBeUndefined();
  await act(async () => view.dispatch(failImageUpload(view.state, 'b', '通信が切れました') ?? {}));
  expect(document.body.textContent).toContain('アップロードできなかった添付があります');
  await act(async () => view.dispatch(failImageUpload(view.state, 'a', '形式が違います') ?? {}));
  const preview = [...document.querySelectorAll<HTMLElement>('[role=tab]')][1];
  await act(async () => preview?.click());
  const pane = view.dom.closest('[hidden]');
  expect(pane).not.toBeNull();
  await act(async () => button('失敗した添付へ移動')?.click());
  expect(pane?.hasAttribute('hidden')).toBe(false);
  expect(document.activeElement?.textContent).toContain('形式が違います');
  const cancels = () =>
    [...document.querySelectorAll('button')].filter((b) => b.textContent === '添付を取り消す');
  await act(async () => cancels()[0]?.click());
  await act(async () => cancels()[0]?.click());
  expect(button('失敗した添付へ移動')).toBeUndefined();
});

it('公開の確認で、「説明を書く」を押すと、プレビューを開いていても、ファイル名のままの説明を選んだ状態で本文に戻る', async () => {
  vi.stubGlobal('fetch', acceptNote);
  showPopoversInJsdom();
  await start();
  const view = EditorView.findFromDOM(document.querySelector('.cm-editor') as HTMLElement);
  if (view === null) throw new Error('エディターがない');
  const url = '/files/01a6b7c2-3456-4789-8abc-0123456789ab/IMG_1001.jpg';
  const input = `手順\n\n![IMG_1001](${url})`;
  await act(async () => view.dispatch({ changes: { from: 0, insert: input } }));
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role=tab]')][1]?.click());
  const pane = view.dom.closest('[hidden]');
  expect(pane).not.toBeNull();
  await act(async () => button('公開設定へ')?.click());
  await act(async () => button('説明を書く')?.click());
  expect(pane?.hasAttribute('hidden')).toBe(false);
  expect(document.activeElement).toBe(view.contentDOM);
  const { from, to } = view.state.selection.main;
  expect(view.state.sliceDoc(from, to)).toBe('IMG_1001');
});
