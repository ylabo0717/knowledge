// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { Activity, act, type ComponentProps, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import type { Book, NoteSummary } from '../../lib/api';

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
// ルーターのないテストでは、本物の Link は移らず onNavigate も呼ばない
vi.mock('next/link', () => ({
  default: ({ onNavigate, ...props }: ComponentProps<'a'> & { onNavigate?: () => void }) =>
    createElement('a', { ...props, onClick: onNavigate }),
}));
const api = vi.hoisted(() => ({
  get: vi.fn(async ({ id }: { id: string }) => ({ id, updatedAt: '2026-12-02T00:00:00Z' })),
  wait: null as Promise<void> | null,
  sent: [] as {
    outline: ({ kind: 'note'; id: string } | { kind: 'heading'; title: string })[];
    title: string;
    visibility: string;
    emoji: string | null;
  }[],
  /** 保存の応答を決める。省けば、送ったとおりに保存する */
  reply: null as null | (() => Promise<never>),
  /** 検索の結果のページ。cursor はページの番号 */
  pages: [] as unknown[][],
}));
vi.mock('../../lib/api', () => ({
  browserApi: {
    notes: { get: api.get },
    search: async ({ cursor = '0' }: { cursor?: string }) => {
      const next = Number(cursor) + 1;
      return {
        results: api.pages[Number(cursor)] ?? [],
        nextCursor: next < api.pages.length ? String(next) : null,
      };
    },
    books: {
      create: async ({ body }: { body: (typeof api.sent)[number] }) => {
        api.sent.push(body);
        await api.wait;
        const noteIds = body.outline.flatMap((entry) => (entry.kind === 'note' ? [entry.id] : []));
        return api.reply === null ? { id: 'book-2', version: 1, noteIds, ...body } : api.reply();
      },
      update: async ({ body }: { body: (typeof api.sent)[number] }) => {
        api.sent.push(body);
        await api.wait;
        const noteIds = body.outline.flatMap((entry) => (entry.kind === 'note' ? [entry.id] : []));
        return api.reply === null ? { id: 'book-1', version: 2, noteIds, ...body } : api.reply();
      },
    },
  },
}));

import { BOOK_HEADINGS_MAX, BOOK_NOTES_MAX } from '@knowledge/contract';
import { asksBeforeUnload } from '../../lib/testing/asks-before-unload';
import { leaveUnasked } from '../../lib/unsaved-mark';
import { BookForm } from './book-form';

const notesOf = (...ids: string[]) => ids.map((id) => ({ kind: 'note' as const, id }));
const note = (id: string, title: string) =>
  ({
    id,
    number: id.charCodeAt(0) - 96,
    title,
    updatedAt: '2026-12-02T00:00:00Z',
    emoji: null,
    visibility: 'public',
    author: { id: 'u1', handle: 'sato', displayName: '佐藤', disabled: false },
  }) as NoteSummary;
const book = {
  id: 'book-1',
  title: '検索を速くする',
  emoji: null,
  description: '',
  visibility: 'private',
  version: 1,
  notes: [note('a', 'A'), note('c', 'C')],
  headings: [],
  noteIds: ['a', 'b', 'c'],
  outline: notesOf('a', 'b', 'c'),
} as unknown as Book;

let root: Root;
/** 編集する画面を出す。shown が false なら、ほかのページへ移って隠れたまま残っている */
const show = (opened: Book | null, shown = true) =>
  act(async () =>
    root.render(
      <WithMessages>
        <Activity mode={shown ? 'visible' : 'hidden'}>
          <BookForm key={opened?.id ?? 'new'} book={opened} userId="u1" />
        </Activity>
      </WithMessages>,
    ),
  );
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent) === name,
  );
const press = (name: string) =>
  act(async () => {
    const pressed = button(name);
    if (pressed === undefined) throw new Error(`「${name}」がない`);
    pressed.focus();
    pressed.click();
  });
const cancelLink = () =>
  [...document.querySelectorAll('a')].find((a) => a.textContent === 'キャンセル');
const titles = () => [...document.querySelectorAll('li p.font-semibold')].map((p) => p.textContent);
const alert = () => document.querySelector('[role=alert]')?.textContent;
const announced = () => document.querySelector('[role=status].sr-only')?.textContent;
const focused = () => document.activeElement?.getAttribute('aria-label');

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  api.get.mockReset();
  Object.assign(api, { wait: null, sent: [], reply: null, pages: [] });
  router.replace.mockReset();
  root = createRoot(document.body);
  await show(book);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('並べ替えても、いま読めないノートを残したまま並び全体を送り、本のページへ移る', async () => {
  expect(titles()).toEqual(['#1 A', '読めないノート', '#3 C']);
  await press('「#3 C」を上へ移動');
  await press('保存する');
  expect(api.sent).toMatchObject([{ outline: notesOf('a', 'c', 'b'), visibility: 'private' }]);
  expect(router.replace).toHaveBeenCalledWith('/books/book-1');
});

it('動かしたノートの同じボタンにフォーカスを残し、動かした先の上の項目を知らせる', async () => {
  await press('「#1 A」を下へ移動');
  expect(titles()).toEqual(['読めないノート', '#1 A', '#3 C']);
  expect(focused()).toBe('「#1 A」を下へ移動');
  expect(announced()).toBe('「#1 A」を「読めないノート（移動前は 2 番目）」の下に移動しました');
  await press('「#1 A」を上へ移動');
  expect(focused()).toBe('「#1 A」を上へ移動');
  expect(announced()).toBe('「#1 A」を先頭に移動しました');
});

it('続けて同じ文になっても、読み上げの要素を作り直して知らせる', async () => {
  const said = () => document.querySelector('[role=status].sr-only > *');
  await press('見出しを追加');
  const first = said();
  await press('見出しを追加');
  expect(said()?.textContent).toBe('見出しを追加しました');
  expect(said()).not.toBe(first);
});

it('読めないノートを移すと、操作名も移動後の番号になる', async () => {
  await press('「読めないノート（2 番目）」を上へ移動');
  expect(button('「読めないノート（1 番目）」を上へ移動')).toBeDefined();
  await press('「読めないノート（1 番目）」を下へ移動');
  expect(focused()).toBe('「読めないノート（2 番目）」を下へ移動');
});

it('読めないノート同士の移動と削除を、それぞれ操作前の位置で読み上げる', async () => {
  await show({ ...book, id: 'missing', notes: [] });
  await press('「読めないノート（2 番目）」を上へ移動');
  expect(announced()).toBe('「読めないノート（移動前は 2 番目）」を先頭に移動しました');
  await press('「読めないノート（1 番目）」を下へ移動');
  expect(announced()).toBe(
    '「読めないノート（移動前は 1 番目）」を「読めないノート（移動前は 2 番目）」の下に移動しました',
  );
  await press('「読めないノート（2 番目）」を本から外す');
  expect(announced()).toBe('「読めないノート（2 番目）」を本から外しました');
});

it('外すと次のノートへ、最後の 1 件なら追加する欄へフォーカスを移す', async () => {
  await press('「#1 A」を本から外す');
  expect(focused()).toBe('「読めないノート（1 番目）」を本から外す');
  await press('「読めないノート（1 番目）」を本から外す');
  await press('「#3 C」を本から外す');
  expect(focused()).toBe('ノートを追加');
});

it('入れられないノートがあれば、どれかを知らせ、並びを残す', async () => {
  api.reply = async () => {
    throw new ORPCError('BOOK_NOTES_UNAVAILABLE', {
      defined: true,
      status: 422,
      data: { noteIds: ['c'] },
    });
  };
  await press('保存する');
  expect(alert()).toContain('必要なら選び直してください：#3 C');
  expect(titles()).toHaveLength(3);
  expect(cancelLink()).toBeDefined();
  expect(router.replace).not.toHaveBeenCalled();
});

it('タイトルが空白だけなら送らない', async () => {
  const input = document.querySelector<HTMLInputElement>('input[name=title]');
  if (input) input.value = '  ';
  await press('保存する');
  expect(api.sent).toEqual([]);
  expect(alert()).toBe('タイトルを入力してください');
});

const finder = () => document.querySelector('input[role=combobox]') as HTMLInputElement;
/** 追加する欄に打ち、候補を読み始めるまでの間を進める */
async function find(q: string) {
  vi.useFakeTimers();
  await act(async () => {
    finder().focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(finder(), q);
    finder().dispatchEvent(new InputEvent('input', { bubbles: true }));
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
}
const key = (name: string) =>
  act(async () => {
    finder().dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
    );
  });

/** 欄に打つ */
const type = (field: HTMLInputElement | HTMLTextAreaElement, text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set?.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });

it.each([
  ['題', 'title'],
  ['説明', 'description'],
])('%sを書き換えると、タブを閉じるときに確かめさせる', async (_, name) => {
  const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name=${name}]`);
  if (field === null) throw new Error('書く欄がない');
  expect(asksBeforeUnload()).toBe(false);
  await type(field, '書き換えた');
  expect(asksBeforeUnload()).toBe(true);
});

describe('ほかのページへ移ったあとでタブを閉じるとき', () => {
  const cancel = () => act(async () => cancelLink()?.click());

  it('変更が残っていれば確かめさせ、戻って保存したら確かめさせない', async () => {
    await press('「#3 C」を上へ移動');
    await show(book, false);
    expect(asksBeforeUnload()).toBe(true);
    await show(book);
    expect(asksBeforeUnload()).toBe(true);
    await press('保存する');
    expect(asksBeforeUnload()).toBe(false);
  });

  it('何も変えていないか、画面が捨てられて変更に戻れなければ、確かめさせない', async () => {
    await show(book, false);
    expect(asksBeforeUnload()).toBe(false);
    await show(book);
    await press('「#3 C」を上へ移動');
    await show(book, false);
    await act(async () => root.render(null));
    expect(asksBeforeUnload()).toBe(false);
  });

  it('保存を待つ間に離れたら、保存できるまで確かめさせる', async () => {
    let answer = () => {};
    api.reply = () =>
      new Promise((resolve) => {
        answer = () => resolve({ ...book, version: 2, outline: notesOf('a', 'c', 'b') } as never);
      });
    await press('「#3 C」を上へ移動');
    await press('保存する');
    await show(book, false);
    expect(asksBeforeUnload()).toBe(true);
    await act(async () => answer());
    expect(asksBeforeUnload()).toBe(false);
  });

  it('「キャンセル」で離れたら確かめさせず、「戻る」で変更の残った欄に来てまた離れたら、確かめさせる', async () => {
    await press('「#3 C」を上へ移動');
    await cancel();
    await show(book, false);
    expect(asksBeforeUnload()).toBe(false);
    await show(book);
    await show(book, false);
    expect(asksBeforeUnload()).toBe(true);
  });

  it('「キャンセル」を押してから移るまでの間に続きを書いて離れたら、確かめさせる', async () => {
    await press('「#3 C」を上へ移動');
    await cancel();
    await press('「#3 C」を上へ移動');
    await show(book, false);
    expect(asksBeforeUnload()).toBe(true);
  });
});

it.each([
  ['出ている', true],
  ['離れたあとの', false],
])(
  'ログアウトなどでアプリが読み込み直すときは、%s画面の変更があっても、その 1 回だけ確かめさせない',
  async (_, shown) => {
    await press('「#3 C」を上へ移動');
    await show(book, shown);
    leaveUnasked();
    expect(asksBeforeUnload()).toBe(false);
    expect(asksBeforeUnload()).toBe(true);
  },
);

it('ノートを探しただけなら、タブを閉じるときに確かめさせない。足したら確かめさせる', async () => {
  api.pages = [[note('d', 'D')]];
  await find('検索');
  expect(asksBeforeUnload()).toBe(false);
  await key('ArrowDown');
  await key('Enter');
  expect(asksBeforeUnload()).toBe(true);
});

it('もう入っているノートばかりのページは飛ばし、見つけたノートをキーボードだけで足せる', async () => {
  api.pages = [[note('a', 'A'), note('c', 'C')], [note('d', 'D')]];
  await find('検索');
  await key('ArrowDown');
  await key('Enter');
  expect(titles()).toEqual(['#1 A', '読めないノート', '#3 C', '#4 D']);
  expect(api.sent).toEqual([]);
});

it('書いた人が古いとしたノートは、候補でも、足したあとの並びでも「古い情報」と分かる', async () => {
  api.pages = [[{ ...note('d', 'D'), status: 'outdated' }]];
  await find('検索');
  expect(document.querySelector('[role=option]')?.textContent).toContain('古い情報');
  await key('ArrowDown');
  await key('Enter');
  const marked = [...document.querySelectorAll('ol > li')].map((row) =>
    row.textContent.includes('古い情報'),
  );
  expect(marked).toEqual([false, false, false, true]);
});

it('上限まで足すと、消えた欄のフォーカスを案内へ移す', async () => {
  const notes = Array.from({ length: BOOK_NOTES_MAX - 1 }, (_, i) => note(`n${i}`, `N${i}`));
  await show({ ...book, id: 'book-2', notes, outline: notesOf(...notes.map(({ id }) => id)) });
  api.pages = [[note('d', 'D')]];
  await find('検索');
  await key('ArrowDown');
  await key('Enter');
  expect(titles()).toHaveLength(BOOK_NOTES_MAX);
  expect(document.activeElement?.textContent).toContain(`${BOOK_NOTES_MAX} 件まで`);
});

it('保存を待つ間に離れ、保存できたあとに戻ってきたら、続けて編集できる', async () => {
  let answer = () => {};
  api.reply = () =>
    new Promise((resolve) => {
      answer = () => resolve({ ...book, version: 2 } as never);
    });
  await press('保存する');
  expect(button('保存中…')).toBeDefined();
  expect(cancelLink()).toBeUndefined();
  history.pushState(null, '', '/elsewhere');
  await show(book, false);
  await act(async () => answer());
  await show(book);
  expect(button('保存する')?.disabled).toBe(false);
  expect(document.querySelector('[inert]')).toBeNull();
  expect(cancelLink()).toBeDefined();
});

it('読む画面から来たら、そのノートを並べた状態で始まり、そのまま作ると本に入る', async () => {
  await act(async () =>
    root.render(
      <WithMessages>
        <BookForm book={null} first={[{ ...note('n', 'N'), revision: 4 }]} userId="u1" />
      </WithMessages>,
    ),
  );
  expect(titles()).toEqual(['#14 N']);
  const input = document.querySelector<HTMLInputElement>('input[name=title]');
  if (input) input.value = '新しい本';
  await press('保存する');
  expect(api.sent).toMatchObject([
    { title: '新しい本', outline: [{ kind: 'note', id: 'n', revision: 4 }] },
  ]);
  expect(router.replace).toHaveBeenCalledWith('/books/book-2');
});

it('作成の応答を失い別の画面で変更されたら、本ができたことを伝え、一覧へ案内する', async () => {
  await show(null);
  const input = document.querySelector<HTMLInputElement>('input[name=title]');
  if (input) input.value = '輪読会';
  api.reply = async () => {
    throw new TypeError('Failed to fetch');
  };
  await press('保存する');
  api.reply = async () => {
    throw new ORPCError('CONFLICT', {
      defined: true,
      status: 409,
      data: { current: { ...book, id: 'book-2', version: 2 } },
    });
  };
  await press('保存する');
  expect(alert()).toContain('本はすでに作成され');
  expect(alert()).toContain('本の一覧');
  expect(alert()).not.toContain('再読み込み');
  expect(document.querySelector<HTMLTextAreaElement>('textarea[readonly]')?.value).toBe('輪読会');
  expect(api.sent).toHaveLength(2);
  expect(router.replace).not.toHaveBeenCalled();
});

it('別の画面が先に改題しても、保存しようとした紹介文、見出し、章の順をコピーできる', async () => {
  const local = {
    ...book,
    id: 'weekly',
    description: '月曜の部\n宿題あり',
    outline: [{ kind: 'heading' as const, title: '今週' }, ...notesOf('a', 'c', 'b')],
  };
  await show(local);
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  api.reply = async () => {
    throw new ORPCError('CONFLICT', {
      defined: true,
      status: 409,
      data: { current: { ...local, title: '別の画面の題', version: 2 } },
    });
  };
  const [first, second] = titles();
  expect(first).toMatch(/A$/);
  expect(second).toMatch(/C$/);
  await press(`「${second}」を上へ移動`);
  await press('保存する');
  expect(alert()).toContain('保存していません');
  expect(writeText).not.toHaveBeenCalled();
  await press('手元の本をコピー');
  const text = `検索を速くする\n\n月曜の部\n宿題あり\n\n【今週】\n1. ${second}\n2. ${first}\n3. 読めないノート`;
  expect(writeText).toHaveBeenCalledWith(text);
  expect(api.sent).toHaveLength(1);
  expect(router.replace).not.toHaveBeenCalled();
  writeText.mockRejectedValueOnce(new Error('denied'));
  await press('手元の本をコピー');
  const backup = document.querySelector<HTMLTextAreaElement>('textarea[readonly]');
  expect(backup?.value).toBe(text);
  expect(document.body.textContent).toContain('コピーできませんでした');
  expect(api.sent).toHaveLength(1);
});

it('絵文字を探しただけでは変えたことにせず、選ぶと変えたことにして保存で送る', async () => {
  await press('絵文字を選ぶ');
  const search = document.querySelector<HTMLInputElement>('[role=dialog] input');
  if (search === null) throw new Error('探す欄がない');
  await type(search, 'a');
  expect(asksBeforeUnload()).toBe(false);
  await press('おすすめ');
  await act(async () => document.querySelector<HTMLElement>('[role=dialog] li button')?.click());
  expect(asksBeforeUnload()).toBe(true);
  await press('保存する');
  expect(api.sent).toMatchObject([{ emoji: '📝' }]);
});

describe('見出し', () => {
  const heading = (title: string) => ({ kind: 'heading' as const, title });
  it('見出しの下で読めない章を動かして外すと、見出しを数えずに位置を読み上げる', async () => {
    await show({
      ...book,
      id: 'chapters',
      notes: [],
      outline: [heading('準備'), ...notesOf('a', 'b'), heading('実行'), ...notesOf('c')],
    });
    await press('「読めないノート（2 番目）」を上へ移動');
    expect(announced()).toBe('「読めないノート（移動前は 2 番目）」を「準備」の下に移動しました');
    await press('「読めないノート（1 番目）」を下へ移動');
    expect(announced()).toBe(
      '「読めないノート（移動前は 1 番目）」を「読めないノート（移動前は 2 番目）」の下に移動しました',
    );
    await press('「読めないノート（3 番目）」を本から外す');
    expect(announced()).toBe('「読めないノート（3 番目）」を本から外しました');
  });

  /** 見出しの欄。並びの順 */
  const fields = () => [...document.querySelectorAll<HTMLInputElement>('li input')];
  /** 並びを、ノートは番号と題、見出しは書いてある文字で読む */
  const rows = () =>
    [...document.querySelectorAll('ol > li')].map((row) => {
      const field = row.querySelector('input');
      const number = row.querySelector('span.tabular-nums')?.textContent;
      return field ? field.value : `${number} ${row.querySelector('p')?.textContent}`;
    });
  const showOutline = (outline: Book['outline'], id = 'book-2') => show({ ...book, id, outline });

  it('最後にも、ノートの上にも足せて、足した欄に続けて書ける。保存すると並びの途中に入る', async () => {
    await press('見出しを追加');
    expect(document.activeElement).toBe(fields()[0]);
    await type(fields()[0] as HTMLInputElement, '実行');
    await press('「#1 A」の上に見出しを追加');
    expect(document.activeElement).toBe(fields()[0]);
    await type(fields()[0] as HTMLInputElement, '準備');
    expect(rows()).toEqual(['準備', '1 #1 A', '2 読めないノート', '3 #3 C', '実行']);
    expect(document.querySelector('h2')?.textContent).toBe('ノート（3 件）');
    await press('保存する');
    const outline = [heading('準備'), ...notesOf('a', 'b', 'c'), heading('実行')];
    expect(api.sent).toMatchObject([{ outline }]);
    expect(router.replace).toHaveBeenCalledWith('/books/book-1');
  });

  it('見出しだけを動かし、下のノートは動かさない。消すと次の行へフォーカスを移す', async () => {
    await showOutline([...notesOf('a', 'c'), heading('準備')]);
    await press('「準備」を上へ移動');
    expect(rows()).toEqual(['1 #1 A', '準備', '2 #3 C']);
    expect(announced()).toBe('「準備」を「#1 A」の下に移動しました');
    await press('「準備」を削除');
    expect(rows()).toEqual(['1 #1 A', '2 #3 C']);
    expect(announced()).toBe('「準備」を削除しました');
    expect(focused()).toBe('「#3 C」を本から外す');
  });

  it('見出しの欄で Enter を押しても保存しない', async () => {
    await showOutline([heading('準備'), ...notesOf('a')]);
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    await act(async () => fields()[0]?.dispatchEvent(enter));
    expect(enter.defaultPrevented).toBe(true);
  });

  it('空白だけの見出しがあれば送らず、わけを出してその欄へフォーカスを移す。直せば保存できる', async () => {
    await showOutline([heading('準備'), ...notesOf('a'), heading('実行'), ...notesOf('c')]);
    await type(fields()[1] as HTMLInputElement, '　 ');
    expect(button('「名前のない見出し」を上へ移動')).toBeDefined();
    await press('保存する');
    expect(api.sent).toEqual([]);
    expect(alert()).toContain('見出しを入力するか、削除してください');
    expect(document.activeElement).toBe(fields()[1]);
    await type(fields()[1] as HTMLInputElement, '運用');
    await press('保存する');
    expect(api.sent).toHaveLength(1);
  });

  it('すぐ下にノートがない見出しだけに、本の目次に表示されないことを添える', async () => {
    await showOutline([heading('空'), heading('準備'), ...notesOf('b'), heading('準備')]);
    const describedBy = (field: HTMLInputElement) =>
      document.getElementById(field.getAttribute('aria-describedby') ?? '')?.textContent ?? '';
    const warned = fields().map((field) => describedBy(field).includes('表示されません'));
    expect(warned).toEqual([true, false, true]);
  });

  it('ノートのない本にも足せる。すべて消すと、ノートを追加する欄へフォーカスを移す', async () => {
    await showOutline([]);
    await press('見出しを追加');
    expect(document.activeElement).toBe(fields()[0]);
    await press('「名前のない見出し」を削除');
    expect(focused()).toBe('ノートを追加');
  });

  it('見出しが上限まであれば、足すボタンを押しても増えず、わけを出す。ノートの上限とは別に数える', async () => {
    const headings = Array.from({ length: BOOK_HEADINGS_MAX - 1 }, (_, i) => heading(`${i}`));
    await showOutline([...headings, ...notesOf('a')]);
    const full = `見出しは ${BOOK_HEADINGS_MAX} 件まで`;
    expect(document.body.textContent).not.toContain(full);
    await press('見出しを追加');
    expect(document.body.textContent).toContain(full);
    await press('見出しを追加');
    await press('「#1 A」の上に見出しを追加');
    expect(fields()).toHaveLength(BOOK_HEADINGS_MAX);
    expect(finder()).not.toBeNull();
  });
});

it('選んだあとに教材が改訂されたら保存せず、並びを残して選び直せる', async () => {
  api.pages = [[{ ...note('d', 'D'), updatedAt: '2026-12-01T00:00:00Z' }]];
  await find('検索');
  await key('ArrowDown');
  await key('Enter');
  await press('保存する');
  expect(api.sent).toEqual([]);
  expect(alert()).toContain('選び直してください');
  expect(titles()).toEqual(['#1 A', '読めないノート', '#3 C', '#4 D']);
});

it.each([
  [new TypeError('Failed to fetch'), '通信状況'],
  [new Error('HTTP 502'), '通信状況'],
  [new ORPCError('UNAUTHORIZED', { defined: true, status: 401 }), 'ログインの有効期限'],
  [new ORPCError('NOT_FOUND', { status: 404 }), '選び直してください'],
] as const)(
  '追加する章を確認できなければ理由を伝え、再試行できる（%s）',
  async (error, message) => {
    api.pages = [[note('d', 'D')]];
    await find('検索');
    await key('ArrowDown');
    await key('Enter');
    api.get.mockRejectedValueOnce(error);
    await press('保存する');
    expect(alert()).toContain(message);
    expect(api.sent).toHaveLength(0);
    await press('保存する');
    expect(api.sent).toHaveLength(1);
  },
);

it.each([
  { opened: null, kind: '作成' },
  { opened: book, kind: '編集' },
])(
  '$kind の保存中に離れ、保存後に戻って題を変えるとき、保存済みの章の再公開では止めない',
  async ({ opened }) => {
    await show(opened);
    const input = document.querySelector<HTMLInputElement>('input[name=title]');
    if (!input) throw new Error('タイトル欄がない');
    await type(input, '輪読会');
    api.pages = [[note('d', 'D')]];
    await find('検索');
    await key('ArrowDown');
    await key('Enter');
    let finish = () => {};
    api.wait = new Promise((resolve) => {
      finish = resolve;
    });
    await press('保存する');
    expect(api.get).toHaveBeenCalledTimes(1);
    history.pushState(null, '', '/elsewhere');
    await show(opened, false);
    await act(async () => finish());
    api.get.mockResolvedValue({ id: 'd', updatedAt: '2026-12-03T00:00:00Z' });
    await show(opened);
    await type(input, '輪読会の記録');
    await press('保存する');
    expect(api.sent.map(({ title }) => title)).toEqual(['輪読会', '輪読会の記録']);
    expect(api.get).toHaveBeenCalledTimes(1);
  },
);

it('同じ題と著者の章を番号で見分け、本文のリンクと移動・除外後に保存する順番が一致する', async () => {
  const notes = [
    { ...note('a', '交通費'), number: 13 },
    { ...note('c', '交通費'), number: 14 },
  ];
  await show({ ...book, id: 'book-2', notes, outline: notesOf('a', 'c') });
  await press('「#14 交通費」を上へ移動');
  expect([...document.querySelectorAll('li a')].map((a) => a.getAttribute('href'))).toEqual([
    '/notes/c',
    '/notes/a',
  ]);
  expect(api.sent).toEqual([]);
  await press('「#13 交通費」を本から外す');
  await press('保存する');
  expect(api.sent).toMatchObject([{ outline: notesOf('c') }]);
});
