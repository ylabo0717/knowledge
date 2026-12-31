// @vitest-environment jsdom

import { renderNote } from '@knowledge/markdown';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

const router = vi.hoisted(() => ({ bfcacheId: 'first', refresh: () => {} }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
/** いまのページに来た操作 */
const arrived = vi.hoisted(() => ({ by: 'push' }));
vi.mock('../../new-note-link', () => ({ arrival: { current: () => arrived.by } }));
const comments = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('../../../lib/api', () => ({ browserApi: { comments } }));

import type { CommentThread, NoteComment } from '../../../lib/api';
import { attachmentMarkdown } from '../../../lib/file-paste';
import { COMMENTS_ID } from '../../../lib/note-sections';
import { CommentCountScope, CommentJump } from './comment-count';
import { Comments } from './comments';

const comment = (id: string, parentId: string | null = null): NoteComment => ({
  id,
  deleted: false,
  parentId,
  author: { id: 'u-1', handle: 'sato', displayName: '佐藤', disabled: false },
  authorType: 'human',
  body: id,
  html: `<p>${id}</p>`,
  quote: null,
  createdAt: '2026-12-23T10:00:00+09:00',
  editedAt: null,
  version: 0,
  likes: { count: 0, liked: false },
  permissions: { edit: false },
});
const threads: CommentThread[] = [
  { ...comment('c-1'), replies: [comment('c-2', 'c-1')] },
  {
    id: 'c-3',
    deleted: true,
    createdAt: '2026-12-23T11:00:00+09:00',
    replies: [comment('c-4', 'c-3')],
  },
];
const MISSING = 'リンク先のコメントは見つかりません。削除された可能性があります。';

let root: Root;
let container: HTMLElement;
/** 移った先の文字 */
let landed: (string | null)[];
const page = (
  linked: string | null,
  initial: CommentThread[] | null,
  locale: 'ja' | 'en' = 'ja',
) => (
  <WithMessages locale={locale}>
    <section aria-labelledby={COMMENTS_ID}>
      <h2 id={COMMENTS_ID}>コメントの見出し</h2>
      <Comments
        noteId="n-1"
        initial={initial}
        acceptsComments={false}
        writer={{ userId: 'u-1', editorMode: 'source', fileMaxMib: 100 }}
        linked={linked}
      />
    </section>
  </WithMessages>
);
const show = (linked: string | null, initial: CommentThread[] | null = threads) =>
  act(async () => root.render(page(linked, initial)));
const press = (name: string) =>
  act(async () =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === name)?.click(),
  );

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  router.bfcacheId = 'first';
  arrived.by = 'push';
  landed = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    landed.push(this.querySelector('.note-body')?.textContent ?? this.textContent);
  };
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  window.history.replaceState(null, '', '/');
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  ['ja', '佐藤のコメント #1'],
  ['en', 'Comment #1 by 佐藤'],
] as const)('説明のない画像だけなら、書いた人と番号で区別する（%s）', async (locale, expected) => {
  const image = {
    ...comment('c-1'),
    body: '![](/files/a.png)',
    html: '<p><img alt="" src="/files/a.png"></p>',
    replies: [],
  };
  await act(async () => root.render(page(null, [image], locale)));
  expect(document.querySelector('article')?.getAttribute('aria-label')).toBe(expected);
});

it.each([
  ['$\\pi r^2$ の面積', 'πr2 の面積'],
  ['[メモ](未定 南館の会議室で) 東館', '[メモ](未定 南館の会議室で) 東館'],
  ['[注](補足 [資料](https://x) 南館', '[注](補足 資料 南館'],
  ['[メモ](未定 南館の会議室で', '[メモ](未定 南館の会議室で'],
  ['\\![資料](https://x)', '!資料'],
  ['`a[0](x)` 南館', 'a[0](x) 南館'],
])('コメントの操作名で、リンクでない文字を残す（%s）', async (body, expected) => {
  await show(null, [{ ...comment('c-1'), body, html: (await renderNote(body)).html, replies: [] }]);
  expect(document.querySelector('article')?.getAttribute('aria-label')).toBe(
    `佐藤のコメント ${expected} #1`,
  );
});

it('リンク名の内側に角括弧があっても、行き先を読まない', async () => {
  await show(null, [
    {
      ...comment('c-1'),
      body: '[手順 [v2] まとめ](https://example.com/x) 南館',
      html: '<p><a href="https://example.com/x">手順 [v2] まとめ</a> 南館</p>',
      replies: [],
    },
  ]);
  expect(document.querySelector('article')?.getAttribute('aria-label')).toBe(
    '佐藤のコメント 手順 [v2] まとめ 南館 #1',
  );
});

it.each([' '.repeat(2048), '<span></span>'.repeat(256)])(
  '抜粋の上限より後ろの文を操作名に含めない',
  async (padding) => {
    await show(null, [
      { ...comment('c-1'), body: '南館 東館', html: `<p>南館${padding}東館</p>`, replies: [] },
    ]);
    expect(document.querySelector('article')?.getAttribute('aria-label')).toBe(
      '佐藤のコメント 南館 #1',
    );
  },
);

it('長いリンクでも行き先を省き、その先に表示される文を読む', async () => {
  const url = `https://example.com/${'a'.repeat(2048)}`;
  await show(null, [
    {
      ...comment('c-1'),
      body: `[資料](${url}) 南館`,
      html: `<p><a href="${url}">資料</a> 南館</p>`,
      replies: [],
    },
  ]);
  expect(document.querySelector('article')?.getAttribute('aria-label')).toBe(
    '佐藤のコメント 資料 南館 #1',
  );
});

it('添付名の角括弧は読み、エスケープ記号と添付先は読まない', async () => {
  const url = '/files/i/report%5B1%5D.png';
  const image = attachmentMarkdown({ filename: 'report[1].png', url, contentType: 'image/png' });
  await show(null, [
    {
      ...comment('c-1'),
      body: `${image} 南館`,
      html: `<p><img src="${url}" alt="report[1]"> 南館</p>`,
      replies: [],
    },
  ]);
  expect(document.querySelector('article')?.getAttribute('aria-label')).toBe(
    '佐藤のコメント report[1] 南館 #1',
  );
});

it('コメントの操作名では画像とリンクの行き先を省き、改行を空白にする', async () => {
  await show(null, [
    {
      ...comment('c-1'),
      body: '![図](/files/photo.png)  \n[資料](https://example.com/docs) 南館',
      html: '<p><img src="/files/photo.png" alt="図"> <a href="https://example.com/docs">資料</a> 南館</p>',
      replies: [],
    },
  ]);
  const copy = [...document.querySelectorAll('button')].find(
    (button) => button.textContent === 'リンクをコピー',
  );
  expect(copy?.getAttribute('aria-label')).toBe('リンクをコピー 佐藤のコメント 図 資料 南館 #1');
});

describe('リンクをコピー', () => {
  it('押すと、そのコメントのリンクをコピーし、少しの間ボタンでも読み上げでも知らせる', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await show(null);
    // 返信にも付き、削除した印には付かない
    const links = [...document.querySelectorAll('button')].filter(
      (button) => button.textContent === 'リンクをコピー',
    );
    expect(links).toHaveLength(3);
    const replyLink = links[1];
    const name = () => replyLink?.getAttribute('aria-label');
    expect(name()).toBe('リンクをコピー 佐藤のコメント c-2 #1-1');
    await act(async () => replyLink?.click());
    expect(writeText.mock.calls).toEqual([[`${location.origin}/notes/n-1?comment=c-2`]]);
    expect(replyLink?.textContent).toBe('コピーしました');
    expect(name()).toBe('コピーしました 佐藤のコメント c-2 #1-1');
    const read = () => [...document.querySelectorAll('[role=status]')].map((e) => e.textContent);
    expect(read()).toContain('コピーしました');
    await act(async () => vi.runAllTimers());
    expect(replyLink?.textContent).toBe('リンクをコピー');
    expect(name()).toBe('リンクをコピー 佐藤のコメント c-2 #1-1');
    expect(read()).not.toContain('コピーしました');
  });

  it('クリップボードを使えなければ、手でコピーできるようリンクを出す。次にコピーできたら消す', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', {});
    await show(null);
    await press('リンクをコピー');
    expect(document.querySelector('[role=alert]')?.textContent).toContain('コピーできませんでした');
    expect(document.querySelector('input')?.value).toBe(`${location.origin}/notes/n-1?comment=c-1`);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await press('リンクをコピー');
    expect(document.querySelector('input')).toBeNull();
  });
});

describe('コメントのリンクで開く', () => {
  it.each([
    { label: '古い順', ordered: threads, id: 'c-1' },
    { label: '新しい順', ordered: threads.toReversed(), id: 'c-1' },
    { label: '返信', ordered: threads, id: 'c-2' },
  ])('$label でもリンク先へ移り、フォーカスを置く', async ({ ordered, id }) => {
    await show(id, ordered);
    expect(landed).toEqual([id]);
    expect(document.activeElement?.querySelector('.note-body')?.textContent).toBe(id);
  });

  it.each(['animationend', 'animationcancel'])(
    '囲みの表示が %s で終わったら、囲む印を外す',
    async (type) => {
      await show('c-1');
      const bubble = document.querySelector('[data-landed] .comment-bubble');
      expect(bubble).not.toBeNull();
      // 途中で「編集」を開くと、吹き出しの見た目が変わって animationcancel になる
      bubble?.dispatchEvent(new Event(type, { bubbles: true }));
      expect(document.querySelector('[data-landed]')).toBeNull();
    },
  );

  it('リンクでなければ移らない', async () => {
    await show(null);
    expect(landed).toEqual([]);
  });

  it('削除されても返信が残っていれば、削除した印へ移る', async () => {
    await show('c-3');
    expect(landed).toEqual(['このコメントは削除されました']);
  });

  it('コメントが見つからなければ、コメントの欄へ移って知らせる', async () => {
    await show('gone');
    expect(landed).toEqual(['コメントの見出し']);
    expect(container.textContent).toContain(MISSING);
  });

  it('開いたあとでそのコメントがなくなっても、もう移らず、知らせも出さない', async () => {
    await show('c-1');
    await show('c-1', []);
    expect(landed).toHaveLength(1);
    expect(container.textContent).not.toContain(MISSING);
  });

  it('同じノートのほかのコメントのリンクで開き直したら移る。戻ったときは移らない', async () => {
    await show('c-1');
    router.bfcacheId = 'second';
    await show('c-2');
    expect(landed).toEqual(['c-1', 'c-2']);
    router.bfcacheId = 'first';
    arrived.by = 'traverse';
    await show('c-1');
    expect(landed).toHaveLength(2);
  });

  it('一覧を読み込めなければコメントの欄へ移り、読み込み直せたらコメントへ移る', async () => {
    comments.list.mockResolvedValue({ comments: threads });
    await show('c-2', null);
    expect(landed).toEqual(['コメントの見出し']);
    expect(container.textContent).not.toContain(MISSING);
    vi.stubGlobal('scrollY', 300);
    await press('再読み込み');
    expect(landed).toEqual(['コメントの見出し', 'c-2']);
  });

  it('読み込み直しを待つ間にコメントの欄から離れたら、一覧が届いても移らない', async () => {
    await show('c-2', null);
    const heading = document.getElementById(COMMENTS_ID) as HTMLElement;
    heading.getBoundingClientRect = () => new DOMRect(0, 5000, 100, 30);
    await show('c-2');
    expect(landed).toEqual(['コメントの見出し']);
    expect(container.textContent).not.toContain(MISSING);
  });

  it('最新の一覧を読み込めず前の一覧を出しているときは、見つからないとは知らせず、読み込み直せたら移る', async () => {
    await show(null, [threads[0] as CommentThread]);
    router.bfcacheId = 'second';
    await show('c-4', null);
    expect(landed).toEqual(['コメントの見出し']);
    expect(container.textContent).not.toContain(MISSING);
    comments.list.mockResolvedValue({ comments: threads });
    await press('再読み込み');
    expect(landed).toEqual(['コメントの見出し', 'c-4']);
  });

  it.each([
    ['読む人がもう送っている', () => vi.stubGlobal('scrollY', 300)],
    [
      'URL に # がある',
      () => window.history.replaceState(null, '', '/notes/n-1?comment=c-1#setup'),
    ],
    ['戻る・進むで来た', () => (arrived.by = 'traverse')],
  ])('%s ときは移らない', async (_, arrange) => {
    arrange();
    await show('c-1');
    expect(landed).toEqual([]);
  });
});

it('本文の横に返信を含む件数を出す。削除の印は数えず、読み直したら更新する', async () => {
  const render = (initial: CommentThread[] | null) =>
    act(async () =>
      root.render(
        <WithMessages>
          <CommentCountScope>
            <CommentJump />
            <Comments
              noteId="n-1"
              initial={initial}
              acceptsComments={false}
              writer={{ userId: 'u-1', editorMode: 'source', fileMaxMib: 100 }}
            />
          </CommentCountScope>
        </WithMessages>,
      ),
    );
  const count = () =>
    document.querySelector('a[href="#note:comments"] [aria-hidden="true"]:not(svg)')?.textContent;
  await render(null);
  expect(count()).toBeUndefined();
  comments.list.mockResolvedValue({ comments: threads });
  await press('再読み込み');
  expect(count()).toBe('3');
  await render([]);
  expect(count()).toBe('0');
});
