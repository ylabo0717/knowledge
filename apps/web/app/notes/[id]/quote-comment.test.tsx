// @vitest-environment jsdom

import { EditorView } from '@codemirror/view';
import { Activity, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

const api = vi.hoisted(() => ({
  create: vi.fn(),
  list: vi.fn(),
  revisions: vi.fn(),
  suggest: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: api.refresh }) }));
vi.mock('../../../lib/api', () => ({
  browserApi: {
    comments: { create: api.create, list: api.list },
    revisions: { get: api.revisions },
    readerSuggestions: { create: api.suggest },
  },
}));

import { ORPCError } from '@orpc/client';
import type { CommentThread } from '../../../lib/api';
import { COMMENTS_ID } from '../../../lib/note-sections';
import { Comments } from './comments';
import { QuoteButton, QuoteScope } from './quote-comment';

const BODY = '<p>版 1 は<b>金曜</b>に出す。</p>\n<p>版 2 は木曜に出す。</p>';
const thread = (over: Partial<Extract<CommentThread, { deleted: false }>> = {}): CommentThread => ({
  id: 'c-1',
  deleted: false,
  parentId: null,
  author: { id: 'u-1', handle: 'sato', displayName: '佐藤', disabled: false },
  authorType: 'human',
  body: '木曜では？',
  html: '<p>木曜では？</p>',
  quote: null,
  createdAt: '2026-12-23T10:00:00+09:00',
  editedAt: null,
  version: 0,
  likes: { count: 0, liked: false },
  permissions: { edit: false },
  replies: [],
  ...over,
});
const quote = { exact: '木曜に出す', prefix: '版 2 は', suffix: '。', revision: 3 };

let root: Root;
const text = () => document.body.textContent ?? '';
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === name);
const press = (name: string) => act(async () => button(name)?.click());
/** コメントを書く欄に出している引用 */
const quoted = () => document.querySelector('.comment-form blockquote')?.textContent;
const editor = () => {
  const element = document.querySelector<HTMLElement>('.comment-form .cm-editor');
  const view = element && EditorView.findFromDOM(element);
  if (!view) throw new Error('書く欄がない');
  return view;
};

const show = (
  threads: CommentThread[] = [],
  acceptsComments = true,
  body = BODY,
  mode: 'visible' | 'hidden' = 'visible',
  { revision = 3, suggestsTo = 'n-1' as string | null } = {},
) =>
  act(async () =>
    root.render(
      <WithMessages>
        <Activity mode={mode}>
          <main data-note-revision="3">
            <QuoteScope>
              <h1>本文の外</h1>
              <div
                className="note-body"
                data-heading-links
                // biome-ignore lint/security/noDangerouslySetInnerHtml: テストの本文
                dangerouslySetInnerHTML={{ __html: body }}
              />
              <QuoteButton
                revision={revision}
                acceptsComments={acceptsComments}
                suggestsTo={suggestsTo === null ? null : { noteId: suggestsTo, writer: 'u-1' }}
              />
              <h2 id={COMMENTS_ID}>コメント</h2>
              <Comments
                noteId="n-1"
                initial={threads}
                acceptsComments={acceptsComments}
                writer={{ userId: 'u-1', editorMode: 'source', fileMaxMib: 100 }}
              />
            </QuoteScope>
          </main>
        </Activity>
      </WithMessages>,
    ),
  );

/** node の中を選び、ブラウザーが知らせるのと同じく selectionchange を送る。null なら選択を解く */
/** node の文をすべて選ぶ。range を渡せば、その中の start 文字目から end 文字目の前まで */
const select = (node: Node | null, range: readonly number[] = []) =>
  act(async () => {
    const selection = document.getSelection();
    selection?.removeAllRanges();
    if (node) selection?.selectAllChildren(node);
    const [start, end] = range;
    if (node?.firstChild && start !== undefined && end !== undefined) {
      selection?.setBaseAndExtent(node.firstChild, start, node.firstChild, end);
    }
    document.dispatchEvent(new Event('selectionchange'));
  });
const pointer = (type: string, target: Element = document.body) =>
  act(async () => {
    const event = new MouseEvent(type, { bubbles: true, button: 0 });
    Object.assign(event, { pointerType: 'mouse' });
    target.dispatchEvent(event);
  });
const key = (init: KeyboardEventInit) =>
  act(async () => document.dispatchEvent(new KeyboardEvent('keydown', init)));
const paragraph = (index: number) => {
  const found = document.querySelectorAll('.note-body[data-heading-links] p')[index];
  if (!found) throw new Error('段落がない');
  return found;
};

/** 欄に value を打つ */
const write = (field: HTMLTextAreaElement | null, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      field,
      value,
    );
    field?.dispatchEvent(new Event('input', { bubbles: true }));
  });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal('visualViewport', null);
  vi.stubGlobal('scrollBy', () => {});
  for (const mock of Object.values(api)) mock.mockReset();
  // jsdom は文字の位置を測れず、送れない
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('本文の文を選んで「コメント」を押すと、書く欄に移って引用を示し、投稿に付ける。投稿したら引用は消える', async () => {
  await show();
  expect(button('コメント')).toBeUndefined();
  await select(paragraph(0));
  await press('コメント');
  expect(quoted()).toBe('版 1 は金曜に出す。');
  expect(editor().hasFocus).toBe(true);
  expect(document.getSelection()?.isCollapsed).toBe(true);
  expect(button('コメント')).toBeUndefined();

  const sent = {
    strikes: [],
    exact: '版 1 は金曜に出す。',
    prefix: '',
    suffix: '\n版 2 は木曜に出す。',
    revision: 3,
  };
  api.create.mockImplementation(async ({ body }) => thread({ body: body.body, quote: body.quote }));
  api.list.mockResolvedValue({ comments: [] });
  await act(async () => editor().dispatch({ changes: { from: 0, insert: '早めたい' } }));
  await press('コメントする');
  expect(api.create.mock.calls[0]?.[0].body).toEqual({
    body: '早めたい',
    parentId: null,
    quote: sent,
  });
  expect(quoted()).toBeUndefined();
});

it('送っている間に選び直した文は、送り終えても次のコメントの引用に残る', async () => {
  await show();
  await select(paragraph(0));
  await press('コメント');
  await act(async () => editor().dispatch({ changes: { from: 0, insert: '早めたい' } }));
  let answer = () => {};
  api.create.mockImplementation(
    ({ body }) =>
      new Promise((resolve) => {
        answer = () => resolve(thread({ body: body.body, quote: body.quote }));
      }),
  );
  api.list.mockResolvedValue({ comments: [] });
  await press('コメントする');
  await select(paragraph(1));
  await press('コメント');
  await act(async () => answer());
  expect(quoted()).toBe('版 2 は木曜に出す。');
});

it('引用を付けたままほかのページへ移って戻っても、書く欄へ飛ばさない', async () => {
  await show();
  await select(paragraph(0));
  await press('コメント');
  await show([], true, BODY, 'hidden');
  await show();
  expect(quoted()).toBe('版 1 は金曜に出す。');
  expect(editor().hasFocus).toBe(false);
});

it('引用は、書いている本文を残したまま、選び直せて、外せる。外すと書く欄に戻る', async () => {
  await show();
  await select(paragraph(0));
  await press('コメント');
  await act(async () => editor().dispatch({ changes: { from: 0, insert: '書きかけ' } }));
  await select(paragraph(1));
  await press('コメント');
  expect(quoted()).toBe('版 2 は木曜に出す。');
  await press('引用を外す');
  expect(quoted()).toBeUndefined();
  expect(editor().hasFocus).toBe(true);
  expect(editor().state.doc.toString()).toBe('書きかけ');
});

it('題・コメント・本文の外の選択と、受け付けないノートでは出さない', async () => {
  await show([thread()]);
  for (const outside of ['h1', 'article .note-body']) {
    await select(document.querySelector(outside));
    expect(button('コメント')).toBeUndefined();
  }
  await show([thread()], false);
  await select(paragraph(0));
  expect(button('コメント')).toBeUndefined();
});

it('マウスで選んでいる間は出さず、離したら出す。選択を解くと消える', async () => {
  await show();
  await pointer('pointerdown', paragraph(0));
  await select(paragraph(0));
  expect(button('コメント')).toBeUndefined();
  await pointer('pointerup', paragraph(0));
  expect(button('コメント')).toBeDefined();
  await select(null);
  expect(button('コメント')).toBeUndefined();
});

it('ボタンを押した瞬間に選択が解けても（iPhone の Safari）、押した文にコメントできる', async () => {
  await show();
  await select(paragraph(1));
  const target = button('コメント');
  await pointer('pointerdown', target);
  await select(null);
  await pointer('pointerup', target);
  await press('コメント');
  expect(quoted()).toBe('版 2 は木曜に出す。');
});

it('Alt+F10 でボタンに移り、Esc で消える', async () => {
  await show();
  await key({ key: 'F10', altKey: true });
  expect(document.activeElement).toBe(document.body);
  await select(paragraph(0));
  await key({ key: 'F10', altKey: true });
  expect(document.activeElement).toBe(button('コメント'));
  await key({ key: 'Escape' });
  expect(button('コメント')).toBeUndefined();
});

it('1,000 文字を超える文では、ボタンの代わりに長さの上限を知らせる', async () => {
  await show([], true, `<p>${'字'.repeat(1000)}</p>\n<p>${'字'.repeat(1001)}</p>`);
  await select(paragraph(0));
  expect(button('コメント')).toBeDefined();
  await select(paragraph(1));
  expect(button('コメント')).toBeUndefined();
  expect(text()).toContain('コメントできるのは 1,000 文字までの文です');
});

it('改訂で一括の単価が変わっても、分納の同じ金額に移らず引用時の版を開ける', async () => {
  api.revisions.mockResolvedValue({ number: 2 });
  const prior = { exact: '上限は10万円', prefix: '一括\n', suffix: '', revision: 2 };
  await show(
    [thread({ quote: prior })],
    true,
    '<h2>分納</h2><p>上限は10万円</p><h2>一括</h2><p>上限は12万円</p>',
  );
  await act(async () => document.querySelector<HTMLElement>('article blockquote button')?.click());
  expect(document.activeElement).not.toBe(paragraph(0));
  expect(document.querySelector('article [role=status] a')?.textContent).toBe(
    '引用元: バージョン 2 の全文',
  );
});

it('本文と表の引用で、取り消した単価だけに取消線を残す', async () => {
  const exact = '旧72,000円 新162,000円';
  const old = { ...quote, exact, strikes: [[1, 8] as [number, number]] };
  await show(
    [thread({ quote: old })],
    true,
    '<table><tbody><tr><td>単価</td><td><del>123</del></td></tr></tbody></table>',
  );
  expect(document.querySelector('article blockquote del')?.textContent).toBe('72,000円');
  await select(document.querySelector('tr'));
  await press('コメント');
  expect(document.querySelector('.comment-form blockquote del')?.textContent).toBe('123');
});

it('一覧の引用は、HTML にせず文字のまま出す', async () => {
  await show([thread({ quote: { ...quote, exact: '<b>木曜</b>' } })]);
  expect(document.querySelector('article blockquote')?.textContent).toContain('<b>木曜</b>');
  expect(document.querySelector('article blockquote b')).toBeNull();
});

it('一覧の引用を押すと、本文の文へ移る', async () => {
  await show([thread({ quote })]);
  const link = document.querySelector<HTMLElement>('article blockquote button');
  expect(link?.textContent).toBe('本文のこの文へ移動: 木曜に出す');
  await act(async () => link?.click());
  expect(document.activeElement).toBe(paragraph(1));
  expect(text()).not.toContain('いまの本文では引用した箇所を特定できません');
  expect(api.revisions).toHaveBeenCalledTimes(1);
});

it.each([
  ['読める版なら、選んだときの版の全文へのリンクも出す', async () => ({ number: 3 }), 1],
  [
    '読めない版なら、リンクは出さない',
    async () => {
      throw new Error('NOT_FOUND');
    },
    0,
  ],
  [
    '版を確かめられなければ、リンクは出さない',
    async () => {
      throw new TypeError('Failed to fetch');
    },
    0,
  ],
])('いまの本文にない引用を押すと、そのことを出す。%s', async (_, revisions, links) => {
  api.revisions.mockImplementation(revisions);
  await show([thread({ quote: { ...quote, exact: '水曜に出す' } })]);
  await act(async () => document.querySelector<HTMLElement>('article blockquote button')?.click());
  expect(document.querySelector('article [role=status]')?.textContent).toContain(
    'いまの本文では引用した箇所を特定できません',
  );
  const found = document.querySelectorAll('article [role=status] a');
  expect(found).toHaveLength(links);
  for (const link of found) {
    expect(link.textContent).toBe('引用元: バージョン 3 の全文');
    expect(link.getAttribute('href')).toBe('/notes/n-1/revisions/3?view=full');
  }
});

it('引用を付けたあとに受け付けなくなったら引用を捨て、また受け付けても付けない', async () => {
  await show();
  await select(paragraph(0));
  await press('コメント');
  await show([], false);
  await show();
  expect(quoted()).toBeUndefined();
});

it('同じ版で本文へ移れるときも、引用の横に節と列、版へのリンクを示す', async () => {
  const html =
    '<h2>一括</h2>\n<table><thead><tr><th>案</th>\n<th>単価</th>\n<th>数量</th></tr></thead>\n<tbody><tr><td>A</td>\n<td><del>123</del></td>\n<td>45</td></tr></tbody></table>';
  api.revisions.mockResolvedValue({ number: 3, html });
  await show(
    [
      thread({
        quote: {
          exact: 'A\n123\n45',
          prefix: '数量\n',
          suffix: '',
          revision: 3,
          strikes: [[2, 5]],
        },
      }),
    ],
    true,
    html,
  );
  const block = document.querySelector('article blockquote');
  expect(block?.textContent).toContain('案 A');
  expect(block?.textContent).toContain('単価 123');
  expect(block?.textContent).toContain('数量 45');
  expect(block?.querySelector('del')?.textContent).toBe('123');
  expect(document.querySelector('article [role=status]')?.textContent).toContain('一括');
  expect(document.querySelector('article [role=status] a')?.getAttribute('href')).toBe(
    '/notes/n-1/revisions/3?view=full',
  );
});

it('同文の2つ目を引用後、末尾に段落を足しただけなら後の節へ戻る', async () => {
  const exact = '上限は10万円';
  const before = '見積条件。'.repeat(8);
  const after = '税込です。'.repeat(8);
  const paragraphText = before + exact + after;
  const html = `<h2>東工区</h2><p>${paragraphText}</p><h2>西工区</h2><p>${paragraphText}</p>`;
  const start = `東工区\n${paragraphText}\n西工区\n${before}`.length;
  const quote = {
    exact,
    start,
    prefix: before.slice(-32),
    suffix: after.slice(0, 32),
    strikes: [],
    revision: 2,
  };
  api.revisions.mockResolvedValue({ number: 2, html });
  await show([thread({ quote })], true, `${html}<p>担当者に確認</p>`);
  await act(async () => document.querySelector<HTMLElement>('article blockquote button')?.click());
  expect(document.activeElement).toBe(paragraph(1));
  expect(document.querySelector('article [role=status] a')?.textContent).toBe(
    '引用元: バージョン 2 の全文',
  );
});

it('「修正を提案」は、提案できる人が、直せる文を選んだときだけ並べる', async () => {
  await show([], true, `${BODY}\n<h2>節</h2>`);
  await select(paragraph(1));
  expect(button('修正を提案')).toBeDefined();
  expect(document.querySelector('[role=status]')?.textContent).toBe(
    '選んだ文にコメントするか、修正を提案できます（Alt+F10 でボタンに移動）',
  );
  // 見出しと、太字をまたぐ文は、コメントだけ
  for (const node of [document.querySelector('.note-body h2'), paragraph(0)]) {
    await select(node);
    expect(button('コメント')).toBeDefined();
    expect(button('修正を提案')).toBeUndefined();
  }
  await show([], true, BODY, 'visible', { suggestsTo: null });
  await select(paragraph(1));
  expect(button('コメント')).toBeDefined();
  expect(button('修正を提案')).toBeUndefined();
});

it('修正を提案している間に公開し直されていたら、書いたものを残して本文を読み直し、もう一度押すと最新の版へ送る', async () => {
  api.suggest.mockRejectedValue(
    new ORPCError('REVISION_CHANGED', { defined: true, status: 409, data: { revision: 4 } }),
  );
  await show();
  await select(paragraph(1));
  await press('修正を提案');
  const field = () => document.querySelector<HTMLTextAreaElement>('[role=dialog] textarea');
  await write(field(), '版 2 は金曜に出す。');
  await press('修正提案を送る');
  expect(text()).toContain('ノートが更新されたため、送っていません。');
  expect(field()?.value).toBe('版 2 は金曜に出す。');
  expect(api.refresh).toHaveBeenCalledOnce();
  await show([], true, BODY, 'visible', { revision: 4 });
  await press('修正提案を送る');
  expect(api.suggest.mock.calls.map(([input]) => input.revision)).toEqual([3, 4]);
});

it('選んだ文が公開し直しで消え、別の文の一部にだけ残っても、書きかけをそこへ付け替えない。自分で選べば続きを書ける', async () => {
  const body = (...texts: string[]) => texts.map((t) => `<p>${t}</p>`).join('\n');
  await show([], true, body('前。', '確認', '後。'));
  const field = () => document.querySelector<HTMLTextAreaElement>('[role=dialog] textarea');
  await select(paragraph(1));
  await press('修正を提案');
  await write(field(), '点検');
  await show([], true, body('別の。', '再確認が要る。'), 'visible', { revision: 4 });
  await press('修正提案を送る');
  expect(
    api.suggest.mock.calls.map(([input]) => [input.prefix, input.exact, input.suffix]),
  ).toEqual([['前。\n', '確認', '\n後。']]);
  expect(field()?.value).toBe('点検');
  await write(field(), '点検する');
  await press('閉じる');

  // 前の文字が違い、自動では付け替えない所
  await show([], true, body('別の。', '再確認'), 'visible', { revision: 5 });
  await select(paragraph(1), [1, 3]);
  await press('修正を提案');
  expect(field()?.value).toBe('点検する');
});

it.each([
  ['どちらも分からなくなる', ['別。', '再確認が要る。'], [1, 1, 3]],
  ['どちらも同じ所だけが残る', ['前。', '確認', '後。'], [1]],
] as const)(
  '同じ文の 2 か所に書いたものは、公開し直されて場所を見分けられなくなっても、どちらも残る: %s',
  async (_, left, chosen) => {
    const body = (texts: readonly string[]) => texts.map((t) => `<p>${t}</p>`).join('\n');
    await show([], true, body(['前。', '確認', '中。', '確認', '後。']));
    const field = () => document.querySelector<HTMLTextAreaElement>('[role=dialog] textarea');
    for (const [at, text] of [
      [1, '点検 1'],
      [3, '点検 2'],
    ] as const) {
      await select(paragraph(at));
      await press('修正を提案');
      await write(field(), text);
      await press('閉じる');
    }
    await show([], true, body(left), 'visible', { revision: 4 });
    api.suggest.mockImplementation(async ({ exact, replacement, reason }) => ({
      ...{ original: exact, replacement, reason, status: 'open' },
    }));
    const [at, ...range] = chosen;
    const seen: (string | undefined)[] = [];
    for (let i = 0; i < 2; i++) {
      await select(paragraph(at), range);
      await press('修正を提案');
      seen.push(field()?.value);
      await press('修正提案を送る');
      await press('閉じる');
    }
    expect(seen.sort()).toEqual(['点検 1', '点検 2']);
  },
);

it('公開し直された本文で前後の文が変わっても、書いたものを同じ文に付けたまま、いまの前後の文字で送り直す', async () => {
  api.suggest.mockRejectedValue(
    new ORPCError('REVISION_CHANGED', { defined: true, status: 409, data: { revision: 4 } }),
  );
  await show();
  const field = () => document.querySelector<HTMLTextAreaElement>('[role=dialog] textarea');
  const open = async () => {
    await select(paragraph(1));
    await press('修正を提案');
  };
  await open();
  await write(field(), '版 2 は金曜に出す。');
  await press('修正提案を送る');
  const edited = '<p>版 1 は出した。</p>\n<p>版 2 は木曜に出す。</p>\n<p>追記。</p>';
  await show([], true, edited, 'visible', { revision: 4 });
  expect(field()?.value).toBe('版 2 は金曜に出す。');
  await press('修正提案を送る');
  expect(
    api.suggest.mock.calls.map(([input]) => [input.revision, input.prefix, input.suffix]),
  ).toEqual([
    [3, '版 1 は金曜に出す。\n', ''],
    [4, '版 1 は出した。\n', '\n追記。'],
  ]);

  // 閉じている間に公開し直されても、選び直せば続きを書ける
  await press('閉じる');
  await show([], true, `<p>冒頭。</p>\n${edited}`, 'visible', { revision: 5 });
  await show([], true, edited.replace('出した', '終わった'), 'visible', { revision: 6 });
  await open();
  expect(field()?.value).toBe('版 2 は金曜に出す。');
});
