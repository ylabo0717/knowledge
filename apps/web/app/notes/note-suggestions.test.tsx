// @vitest-environment jsdom
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { ListedSuggestion, NoteDraft } from '../../lib/api';

const router = vi.hoisted(() => ({ bfcacheId: 'a', refresh: () => {}, replace: () => {} }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/notes/n1/edit',
}));
const api = vi.hoisted(() => ({
  notes: {
    getDraft: vi.fn(),
    // 書き足した分の保存。ここでは済まなくてよい
    update: () => new Promise(() => {}),
    // 公開中のノートの「いいね」などの印。ここでは読めなくてよい
    get: async () => {
      throw new Error('offline');
    },
  },
  suggestions: { list: vi.fn(), apply: vi.fn(), close: vi.fn() },
}));
vi.mock('../../lib/api', async (original) => ({
  ...(await original<typeof import('../../lib/api')>()),
  browserApi: { ...api, recordUsage: async () => {}, preview: async () => ({ html: '' }) },
}));

import { WithMessages } from '../../i18n/testing';
import { takeWrites } from '../../lib/own-writes';
import { note } from '../../lib/testing/autosave-scenario';
import { showPopoversInJsdom } from '../../lib/testing/shown-popovers';
import { NoteEditor } from './note-editor';

const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === name);

const suggestion = (id: string, at: number): ListedSuggestion => ({
  id,
  status: 'open',
  content: {
    kind: 'text',
    headingText: null,
    paragraph: '鍵をを回す。鍵をを抜く。',
    start: at,
    original: 'をを',
    replacement: 'を',
  },
  reason: '重なっている',
  category: 'typo',
  priority: 'high',
  evidence: 'https://example.com/style',
  origin: { kind: 'token', tokenName: '点検用の AI', baseVersion: 2 },
  own: false,
  createdAt: '2027-01-01T00:00:00.000Z',
  closedAt: null,
  reply: null,
  appliedVersion: null,
  state: 'ready',
  at,
  relation: null,
});

const relationSuggestion: ListedSuggestion = {
  ...suggestion('r1', 0),
  content: {
    kind: 'relation',
    relation: {
      kind: 'supplements',
      condition: null,
      source: { heading: null, evidence: '鍵をを回す。' },
      target: { noteId: 'n2', revision: 1, heading: null, evidence: '鍵の種類' },
    },
  },
  at: null,
};

async function openEditor(opened: NoteDraft) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom にはない
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  Element.prototype.checkVisibility ??= () => true;
  showPopoversInJsdom();
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <WithMessages>
        <NoteEditor note={opened} fileMaxMib={100} editorMode="source" userId="me" />
      </WithMessages>,
    ),
  );
  return {
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    },
  };
}

it('編集画面で修正提案を反映すると、見ていたバージョンと選んだ提案だけを送り、本文の 1 か所を替えて件数を減らす', async () => {
  let server: NoteDraft = { ...note(2, '鍵をを回す。鍵をを抜く。'), publishedRevision: 1 };
  let open = [suggestion('s1', 1), suggestion('s2', 7)];
  api.notes.getDraft.mockImplementation(async () => server);
  api.suggestions.list.mockImplementation(async () => ({
    version: server.version,
    suggestions: open,
  }));
  api.suggestions.apply.mockImplementation(async () => {
    server = { ...server, version: 3, markdown: '鍵をを回す。鍵を抜く。' };
    open = [{ ...suggestion('s1', 1), state: 'needs_review', at: null }];
    return { suggestion: { ...suggestion('s2', 7), status: 'applied' }, draft: server };
  });
  const screen = await openEditor(server);
  await act(async () => button('修正提案（2 件）')?.click());
  const rows = () => [...document.querySelectorAll('[role=dialog] li')];
  const [, second] = rows();
  expect(second?.textContent).toContain('鍵をを回す。鍵変更前：をを変更後：を抜く。');
  for (const shown of [
    '最初の見出しより前',
    '誤字',
    '優先度 高',
    '重なっている',
    '点検用の AI 経由',
  ])
    expect(second?.textContent).toContain(shown);
  expect(second?.querySelector('a')?.getAttribute('href')).toBe('https://example.com/style');
  await act(async () =>
    [...(second?.querySelectorAll('button') ?? [])]
      .find((b) => b.textContent === '下書きに反映')
      ?.click(),
  );
  expect(api.suggestions.apply.mock.calls.map(([input]) => input)).toEqual([
    { params: { id: 'n1', suggestionId: 's2' }, headers: { 'if-match': '"2"' }, body: {} },
  ]);
  expect(document.querySelector('.cm-content')?.textContent).toBe('鍵をを回す。鍵を抜く。');
  expect(button('修正提案（1 件）')).toBeDefined();
  const [first, decided] = rows();
  expect(first?.textContent).toContain('要確認');
  expect(decided?.textContent).toContain(
    '下書きに反映しました。公開中のノートは変わっていません。',
  );
  await screen.close();
});

it('読者が送った修正提案は、送った人の名前を出し、無効になった人なら「利用を終了したユーザー」とする。自分が送ったものには、決める操作の代わりに取り下げる操作を出す', async () => {
  const fromReader = (id: string, displayName: string, own: boolean, disabled = false) => ({
    ...suggestion(id, 1),
    ...{ reason: null, category: null, priority: null, evidence: null, own },
    origin: { kind: 'reader' as const, displayName, disabled, revision: 1 },
  });
  const opened = { ...note(2, '鍵をを回す。鍵をを抜く。'), id: 'n-reader', publishedRevision: 1 };
  api.notes.getDraft.mockResolvedValue(opened);
  api.suggestions.list.mockResolvedValue({
    version: 2,
    suggestions: [
      fromReader('s1', '読者 花子', false),
      fromReader('s2', '共同編集者 太郎', true),
      fromReader('s3', 'やめた 次郎', false, true),
    ],
  });
  const screen = await openEditor(opened);
  await act(async () => button('修正提案（3 件）')?.click());
  const rows = [...document.querySelectorAll('[role=dialog] li')];
  const shown = rows.map((row) => ({
    sender: row.querySelector(':scope > p:last-of-type')?.textContent,
    buttons: [...row.querySelectorAll('button')].map((b) => b.textContent),
  }));
  expect(shown).toEqual([
    { sender: '読者 花子', buttons: ['下書きに反映', '見送る', '対応済みにする'] },
    { sender: '共同編集者 太郎', buttons: ['取り下げる'] },
    { sender: '利用を終了したユーザー', buttons: ['下書きに反映', '見送る', '対応済みにする'] },
  ]);
  await screen.close();
});

it('頼んだレビューの指摘は、修正提案と同じ一覧に並べて数え、指している文・修正案・理由・AI の名前を見せる。反映の操作は出さない', async () => {
  const opened = { ...note(2, '鍵をを回す。'), id: 'n-remark', publishedRevision: 1 };
  const remark = (
    id: string,
    original: string | null,
    replacement: string | null,
  ): ListedSuggestion => ({
    ...suggestion(id, 1),
    ...{ state: null, at: null, category: null, priority: null, evidence: null },
    reason: `${id} の理由`,
    content: { kind: 'remark', original, replacement },
    origin: { kind: 'review', agent: 'claude_code', baseVersion: 2 },
  });
  api.notes.getDraft.mockResolvedValue(opened);
  api.suggestions.list.mockResolvedValue({
    version: 2,
    suggestions: [
      suggestion('s1', 1),
      remark('s2', '鍵をを\n回す。', '鍵を回す。'),
      remark('s3', '鍵をを回す。', null),
      remark('s4', '鍵をを回す。', ''),
      remark('s5', null, '鍵の節を足す。'),
      remark('s6', null, null),
    ],
  });
  const screen = await openEditor(opened);
  await act(async () => button('修正提案（6 件）')?.click());
  const shown = [...document.querySelectorAll('[role=dialog] li')].slice(1).map((row) => ({
    texts: [...row.children].slice(0, -1).map((part) => part.textContent),
    buttons: [...row.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')),
  }));
  const from = 'Claude Code 経由';
  const decide = (text: string) => [`見送る：${text}`, `対応済みにする：${text}`];
  expect(shown).toEqual([
    {
      texts: ['指摘', '変更前：鍵をを\n回す。変更後：鍵を回す。', 's2 の理由', from],
      buttons: ['修正案をコピー：鍵をを\n回す。', ...decide('鍵をを\n回す。')],
    },
    { texts: ['指摘', '鍵をを回す。', 's3 の理由', from], buttons: decide('鍵をを回す。') },
    // 空の修正案は、消すこと
    { texts: ['指摘', '変更前：鍵をを回す。', 's4 の理由', from], buttons: decide('鍵をを回す。') },
    {
      texts: ['指摘', '変更後：鍵の節を足す。', 's5 の理由', from],
      buttons: ['修正案をコピー：s5 の理由', ...decide('s5 の理由')],
    },
    { texts: ['指摘', 's6 の理由', from], buttons: decide('s6 の理由') },
  ]);
  await screen.close();
});

it('読者の修正提案は、見送る前に返事を書ける。返事の欄を開くと欄へ、やめると「見送る」へフォーカスを移す', async () => {
  const opened = { ...note(2, '鍵をを回す。'), id: 'n-reply', publishedRevision: 1 };
  api.notes.getDraft.mockResolvedValue(opened);
  const origin = { kind: 'reader' as const, displayName: '読者 花子', revision: 1 };
  api.suggestions.list.mockResolvedValue({
    version: 2,
    suggestions: [{ ...suggestion('s1', 1), origin }],
  });
  const screen = await openEditor(opened);
  await act(async () => button('修正提案（1 件）')?.click());
  const field = () => document.querySelector<HTMLTextAreaElement>('[role=dialog] textarea');
  await act(async () => button('見送る')?.click());
  expect(api.suggestions.close).not.toHaveBeenCalled();
  expect(field()?.labels[0]?.textContent).toBe('提案した人への返事（任意）');
  expect(document.activeElement).toBe(field());
  await act(async () => button('キャンセル')?.click());
  expect(field()).toBeNull();
  expect(document.activeElement).toBe(button('見送る'));
  await screen.close();
});

it('原稿の確認を頼んだ人の案は、だれが返したかと、AI から返したかを出し、見送る前に返事を書ける', async () => {
  const opened = { ...note(2, '鍵をを回す。'), id: 'n-peer' };
  api.notes.getDraft.mockResolvedValue(opened);
  const peer = {
    kind: 'peer' as const,
    displayName: '確認 太郎',
    disabled: false,
    reviewId: 'r1',
    baseVersion: 1,
  };
  const bare = { reason: null, category: null, priority: null, evidence: null };
  api.suggestions.list.mockResolvedValue({
    version: 2,
    suggestions: [
      { ...suggestion('s1', 1), ...bare, origin: { ...peer, byAgent: false } },
      { ...suggestion('s2', 1), ...bare, origin: { ...peer, byAgent: true } },
    ],
  });
  const screen = await openEditor(opened);
  await act(async () => button('修正提案（2 件）')?.click());
  const senders = [...document.querySelectorAll('[role=dialog] li')].map(
    (row) => [...row.querySelectorAll(':scope > p')].at(-1)?.textContent,
  );
  expect(senders).toEqual(['確認 太郎', '確認 太郎（AI）']);
  await act(async () => button('見送る')?.click());
  expect(api.suggestions.close).not.toHaveBeenCalled();
  const field = document.querySelector<HTMLTextAreaElement>('[role=dialog] textarea');
  expect(field?.labels[0]?.textContent).toBe('提案した人への返事（任意）');
  await screen.close();
});

it('見送ると、「戻る」で開く読む画面に、件数を読み直させる', async () => {
  api.notes.getDraft.mockResolvedValue({ ...note(2, '鍵をを回す。'), id: 'n-back' });
  api.suggestions.list.mockResolvedValue({ version: 2, suggestions: [suggestion('s1', 1)] });
  api.suggestions.close.mockResolvedValue({
    ...suggestion('s1', 1),
    status: 'declined',
  });
  const screen = await openEditor({ ...note(2, '鍵をを回す。'), id: 'n-back' });
  await act(async () => button('修正提案（1 件）')?.click());
  takeWrites();
  await act(async () => button('見送る')?.click());
  expect(takeWrites()).toBe(true);
  await screen.close();
});

it('ノートを非公開にしている間は、読者の修正提案だけに、反映できないわけを出す', async () => {
  const opened: NoteDraft = {
    ...note(2, '鍵をを回す。'),
    id: 'n-private',
    publishedRevision: 1,
    visibility: 'private',
  };
  api.notes.getDraft.mockResolvedValue(opened);
  const origin = { kind: 'reader' as const, displayName: '読者 花子', revision: 1 };
  const review = { state: 'needs_review' as const, at: null };
  api.suggestions.list.mockResolvedValue({
    version: 2,
    suggestions: [
      { ...suggestion('s1', 1), ...review, origin },
      { ...suggestion('s2', 1), ...review },
    ],
  });
  const screen = await openEditor(opened);
  await act(async () => button('修正提案（2 件）')?.click());
  const told = [...document.querySelectorAll('[role=dialog] li')].map((row) =>
    row.textContent?.includes('ノートを非公開にしている間は、読者からの修正提案を反映できません'),
  );
  expect(told).toEqual([true, false]);
  await screen.close();
});

it.each([
  ['合わせられる', []],
  ['合わせる間にも書かれる', ['書かれる']],
  ['読めず、知らせから読み直す', ['読めない', '読めない']],
  ['読んでいる間に一覧だけが新しくなる', ['遅い', '遅い', '遅い']],
])(
  '開いている間に AI が下書きを書き換えて提案を足していたら、いまの下書きに合わせて反映できるようにする: %s',
  async (_, troubles) => {
    let server: NoteDraft = {
      ...note(2, '鍵を回す。'),
      id: `n-${troubles}`,
      publishedRevision: 1,
    };
    // 開いた直後は、前の一覧と読み直した一覧で、2 度合わせようとする
    const left = [...troubles];
    const slow: (() => void)[] = [];
    api.notes.getDraft.mockImplementation(async () => {
      const trouble = left.shift();
      if (trouble === '遅い') {
        const read = server;
        await new Promise<void>((resolve) => slow.push(resolve));
        return read;
      }
      if (trouble === '読めない') throw new TypeError('Failed to fetch');
      if (trouble === '書かれる') {
        server = { ...server, version: 4, markdown: `（${server.markdown}` };
      }
      return server;
    });
    api.suggestions.list.mockImplementation(async () => ({
      version: server.version,
      suggestions: server.version === 2 ? [] : [suggestion('s1', server.markdown.indexOf('をを'))],
    }));
    const screen = await openEditor(server);
    server = { ...server, version: 3, markdown: '鍵をを回す。鍵をを抜く。' };
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(document.querySelector('.cm-content')?.textContent).toBe('鍵を回す。');
    await act(async () => button('修正提案（1 件）')?.click());
    if (troubles.includes('読めない')) {
      const alert = document.querySelector('[role=dialog] [role=alert]');
      await act(async () => alert?.querySelector('button')?.click());
    }
    if (troubles.includes('遅い')) {
      server = { ...server, version: 4, markdown: `（${server.markdown}` };
      await act(async () => window.dispatchEvent(new Event('focus')));
      expect(slow).toHaveLength(3);
      for (const finish of slow) await act(async () => finish());
    }
    expect(document.querySelector('.cm-content')?.textContent).toBe(server.markdown);
    api.suggestions.apply.mockClear();
    await act(async () => button('下書きに反映')?.click());
    expect(api.suggestions.apply.mock.calls.map(([{ headers }]) => headers)).toEqual([
      { 'if-match': `"${server.version}"` },
    ]);
    await screen.close();
  },
);

it.each([
  ['出したまま', false],
  ['応答が返る前に閉じる', true],
])(
  'ほかの画面が先に書いていて反映を断られたら、わけを見せ、元に戻してもほかの画面が書いた文を消さない: %s',
  async (_, closes) => {
    let server: NoteDraft = { ...note(2, '鍵をを回す。'), id: `r-${closes}`, publishedRevision: 1 };
    api.notes.getDraft.mockImplementation(async () => server);
    api.suggestions.list.mockImplementation(async () => ({
      version: server.version,
      suggestions: [suggestion('s1', server.markdown.indexOf('をを'))],
    }));
    let refuse = () => {};
    api.suggestions.apply.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          refuse = () =>
            reject(
              new ORPCError('CONFLICT', { defined: true, status: 409, data: { current: server } }),
            );
        }),
    );
    const screen = await openEditor(server);
    const body = () => document.querySelector('.cm-content')?.textContent;
    await act(async () => button('修正提案（1 件）')?.click());
    server = { ...server, version: 3, markdown: 'ほかの文。鍵をを回す。' };
    await act(async () => button('下書きに反映')?.click());
    expect(body()).toBe('鍵を回す。');
    if (closes) await act(async () => button('閉じる')?.click());
    await act(async () => refuse());
    if (closes) {
      expect(document.querySelector('[role=dialog]')).toBeNull();
      expect(document.body.textContent).toContain('ほかの画面で下書きが変わりました');
      await act(async () => button('修正提案（1 件）')?.click());
    }
    expect(body()).toBe('ほかの文。鍵をを回す。');
    const refusal = () => document.querySelector('[role=dialog] li [role=alert]')?.textContent;
    expect(refusal()).toContain('ほかの画面で下書きが変わりました');
    // わけを読む前にまた書かれても、消さない
    server = { ...server, version: 4, markdown: `（${server.markdown}` };
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(body()).toBe('（ほかの文。鍵をを回す。');
    expect(refusal()).toContain('ほかの画面で下書きが変わりました');
    const view = EditorView.findFromDOM(document.querySelector('.cm-editor') as HTMLElement);
    await act(async () => void (view && undo(view)));
    expect(body()).toContain('ほかの文。');
    await screen.close();
  },
);

it.each([
  ['何も書かない', '', 'すでに下書きへの反映', '鍵をを回す。'],
  ['書き足す', '追記', '本文は元に戻していません', '追記鍵を回す。'],
])(
  '反映を待つ間に離れて断られたら、開き直したときに本文と合うわけを見せ、提案がなくなっていても閉じられる: %s',
  async (_, typed, reason, body) => {
    const opened: NoteDraft = {
      ...note(2, '鍵をを回す。'),
      id: `k-${typed}`,
      publishedRevision: 1,
    };
    api.notes.getDraft.mockImplementation(async () => opened);
    const before = suggestion('s1', 1);
    let listed = [before];
    api.suggestions.list.mockImplementation(async () => ({ version: 2, suggestions: listed }));
    let refuse = () => {};
    api.suggestions.apply.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          refuse = () =>
            reject(
              new ORPCError('SUGGESTION_CLOSED', {
                defined: true,
                status: 409,
                data: { suggestion: { ...before, status: 'declined' } },
              }),
            );
        }),
    );
    const left = await openEditor(opened);
    await act(async () => button('修正提案（1 件）')?.click());
    await act(async () => button('下書きに反映')?.click());
    await act(async () => button('閉じる')?.click());
    const view = EditorView.findFromDOM(document.querySelector('.cm-editor') as HTMLElement);
    await act(async () => view?.dispatch({ changes: { from: 0, insert: typed } }));
    await left.close();
    listed = [];
    await act(async () => refuse());
    const screen = await openEditor(opened);
    expect(document.querySelector('.cm-content')?.textContent).toBe(body);
    expect(button('修正提案（1 件）')).toBeUndefined();
    expect(document.body.textContent).toContain(reason);
    await act(async () => button('閉じる')?.click());
    expect(document.body.textContent).not.toContain(reason);
    await screen.close();
  },
);

it('ほかのノートとの関係の提案は、件数に入れず、並べない', async () => {
  const opened = { ...note(2, '鍵をを回す。鍵をを抜く。'), id: 'with-relation' };
  let open = [relationSuggestion, suggestion('s1', 1)];
  api.notes.getDraft.mockImplementation(async () => opened);
  api.suggestions.list.mockImplementation(async () => ({ version: 2, suggestions: open }));
  const screen = await openEditor(opened);
  await act(async () => button('修正提案（1 件）')?.click());
  expect(document.querySelectorAll('[role=dialog] li')).toHaveLength(1);
  await act(async () => button('閉じる')?.click());
  open = [relationSuggestion];
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(document.body.textContent).not.toContain('修正提案');
  await screen.close();
});
