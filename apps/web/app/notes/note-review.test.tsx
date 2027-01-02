// @vitest-environment jsdom
import { EditorView } from '@codemirror/view';
import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { NoteDraft, Review } from '../../lib/api';

const router = vi.hoisted(() => ({ bfcacheId: 'a', refresh: () => {}, replace: () => {} }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/notes/n1/edit',
}));
const api = vi.hoisted(() => ({
  notes: { getDraft: vi.fn(), update: vi.fn() },
  suggestions: { list: vi.fn() },
  reviews: { start: vi.fn(), latest: vi.fn(), cancel: vi.fn() },
}));
vi.mock('../../lib/api', async (original) => ({
  ...(await original<typeof import('../../lib/api')>()),
  browserApi: { ...api, recordUsage: async () => {}, preview: async () => ({ html: '' }) },
}));

import { WithMessages } from '../../i18n/testing';
import { AUTOSAVE_DELAY_MS } from '../../lib/autosave';
import { note } from '../../lib/testing/autosave-scenario';
import { showPopoversInJsdom } from '../../lib/testing/shown-popovers';
import { until as settled } from '../../lib/testing/until';
import { NoteEditor } from './note-editor';

const HANAKO = { id: 'u-hanako', handle: 'hanako', displayName: '花子', disabled: false };

/** 依頼した時刻。画面の時計も、ここで止める */
const AT = '2027-01-01T00:00:00.000Z';
const TEXT = '鍵をを用意する。\n\n鍵をを回す。';

type Ask = { type: string; reviewId?: string; secret?: string };
/** 拡張への頼みと、その答え。答えを決めていない頼みには答えない */
let asks: Ask[];
let answers: Partial<Record<string, unknown>>;
const extension = ({ data }: MessageEvent) => {
  if (data?.knowledge !== 'ai-review' || !data.ask) return;
  asks.push(data.ask);
  const answer = answers[data.ask.type];
  if (answer !== undefined) reply(data.id, answer);
  else pending = (given) => reply(data.id, given);
};
let pending: (answer: unknown) => void;
/** 拡張から画面への知らせ */
const arrive = (data: object) =>
  window.dispatchEvent(
    new MessageEvent('message', {
      source: window,
      origin: location.origin,
      data: { knowledge: 'ai-review', ...data },
    }),
  );
const reply = (id: number, answer: unknown) => arrive({ id, answer });

/** サーバーの依頼 */
let server: Review | null;
const started = (body: Pick<Review, 'agent' | 'focus' | 'instruction' | 'scope'>): Review => ({
  ...body,
  id: 'r1',
  baseVersion: 2,
  createdAt: AT,
  expiresAt: '2027-01-01T00:15:00.000Z',
  state: { kind: 'running' },
});
const end = (state: Review['state']) => {
  if (server) server = { ...server, state };
};

/** 前のテストの原稿の続きを開かないよう、テストごとに別のノートにする */
let id = 0;
const saved = (version: number, markdown = TEXT): NoteDraft => ({
  ...note(version, markdown),
  id: `n${id}`,
  publishedRevision: null,
});

/** 入力が止まったあとの自動保存 */
let autosave: () => void;
let close: () => Promise<void>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(AT) });
  // 自動保存は、autosave を呼んだときだけ走らせる。混んだ機械で「レビューを依頼」を押すより先に走ると、結果が変わる
  const timer = window.setTimeout;
  vi.stubGlobal('setTimeout', (run: () => void, ms?: number) => {
    if (ms !== AUTOSAVE_DELAY_MS) return timer(run, ms);
    autosave = run;
  });
  asks = [];
  id += 1;
  answers = {
    hello: { ok: true, protocol: 1 },
    agents: {
      ok: true,
      agents: [
        { agent: 'claude_code', installed: true },
        { agent: 'codex', installed: true },
        { agent: 'copilot', installed: false },
      ],
      preferred: 'codex',
    },
    stop: { ok: true },
  };
  server = null;
  window.addEventListener('message', extension);
  api.suggestions.list.mockResolvedValue({ version: 2, suggestions: [] });
  api.reviews.latest.mockImplementation(async () => ({ review: server }));
  api.reviews.start.mockImplementation(async ({ body }) => {
    server = started(body);
    return { review: server, secret: 'knowledge_review_x' };
  });
  api.reviews.cancel.mockImplementation(async () => {
    end({ kind: 'canceled', at: AT });
    return server;
  });
});
afterEach(async () => {
  await close();
  window.removeEventListener('message', extension);
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function openEditor(opened = saved(2)) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom にはない
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  Element.prototype.checkVisibility ??= () => true;
  showPopoversInJsdom();
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  close = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  await act(async () =>
    root.render(
      <WithMessages>
        <NoteEditor note={opened} fileMaxMib={100} editorMode="source" userId="me" />
      </WithMessages>,
    ),
  );
}
/** 当てはまるまで待つ */
const until = (met: () => boolean | undefined, what: string) =>
  settled(async () => {
    await act(async () => {});
    if (!met()) throw new Error(`まだ：${what}`);
  });
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === name);
const press = async (name: string) => {
  await until(() => button(name) !== undefined, name);
  await act(async () => button(name)?.click());
};
const dialog = () => document.querySelector('[role=dialog]')?.textContent ?? '';
const shows = (text: string) => until(() => document.body.textContent?.includes(text), text);
/** 拡張の答えを待つ時間（3 秒）の上限まで進め、答えなかったことにする。run は、拡張に聞く操作 */
const unanswered = async (run: () => Promise<void>) => {
  const limit = vi.spyOn(window, 'setTimeout');
  answers = {};
  const before = asks.length;
  await run();
  await until(() => asks.length > before, '拡張に聞く');
  const giveUp = limit.mock.calls.find(([, ms]) => ms === 3_000)?.[0];
  limit.mockRestore();
  if (giveUp === undefined) throw new Error('待つ時間に上限がない');
  await act(async () => (giveUp as () => void)());
};
/** 依頼の欄を開き、AI が選べるまで待つ */
const openForm = async () => {
  await press('AI レビュー');
  await until(() => button('レビューを依頼')?.ariaDisabled !== 'true', '依頼できる');
};
const view = () => {
  const found = EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor') as never);
  if (found === null) throw new Error('エディターがない');
  return found;
};

it('拡張が答えなければ、編集画面に何も足さず、依頼も読まない', async () => {
  await unanswered(openEditor);
  expect(button('AI レビュー')).toBeUndefined();
  expect(api.reviews.latest).not.toHaveBeenCalled();
});

it('編集画面を閉じたら、拡張の答えを待つのをやめる', async () => {
  const limit = vi.spyOn(window, 'setTimeout');
  const stopped = vi.spyOn(window, 'clearTimeout');
  answers = {};
  await openEditor();
  const waiting = limit.mock.results[limit.mock.calls.findIndex(([, ms]) => ms === 3_000)]?.value;
  expect(waiting).toBeDefined();
  await close();
  close = async () => {};
  expect(stopped).toHaveBeenCalledWith(waiting);
  vi.restoreAllMocks();
});

it.each([
  ['編集画面を開いたまま拡張を許す', () => arrive({ ready: true })],
  [
    '止まっていた拡張が答えに遅れたあと、画面に戻る',
    () => window.dispatchEvent(new Event('focus')),
  ],
])('%sと、読み込み直さなくても「AI レビュー」が出る', async (_, happen) => {
  const { hello } = answers;
  await unanswered(openEditor);
  answers = { hello };
  await act(async () => void happen());
  await until(() => button('AI レビュー') !== undefined, '出る');
});

it('打った分を保存してから、全文のレビューを、選んだ観点と AI で頼む。秘密の値は拡張にだけ渡し、結果が届くと提案を読み直す', async () => {
  api.notes.update.mockImplementation(async ({ body }) => ({
    ...saved(3),
    ...body,
  }));
  await openEditor();
  await until(() => button('AI レビュー') !== undefined, '入口');
  await act(async () => view().dispatch({ changes: { from: 0, insert: '前置き。' } }));
  await openForm();
  expect(dialog()).toContain('下書きの全文をレビューします。');
  expect(dialog()).toContain('Codex CLI を通じて AI のサービスに送信される');
  const typo = [...document.querySelectorAll('label')].find((l) => l.textContent === '誤字');
  await act(async () => typo?.querySelector('button')?.click());
  await press('レビューを依頼');
  await until(() => api.reviews.start.mock.calls.length === 1, '頼む');
  expect(api.reviews.start.mock.calls[0]?.[0]).toEqual({
    params: { id: `n${id}` },
    headers: { 'if-match': '"3"' },
    body: { agent: 'codex', focus: ['typo'], instruction: null, scope: null },
  });
  await shows('AI レビュー中…');
  await until(() => asks.some(({ type }) => type === 'review'), '渡す');
  expect(asks.at(-1)).toEqual({ type: 'review', reviewId: 'r1', secret: 'knowledge_review_x' });
  const reads = api.suggestions.list.mock.calls.length;
  end({ kind: 'done', at: AT, suggested: 2, refused: 0 });
  await act(async () => pending({ ok: true }));
  await shows('レビューが終わりました。修正提案が 2 件あります。');
  await until(() => api.suggestions.list.mock.calls.length > reads, '提案を読み直す');
});

it('選んだ文だけを頼める。渡せなければ依頼を取り消してわけを出し、やり直しても全文に替えない', async () => {
  answers.review = { ok: false, trouble: 'host_missing' };
  await openEditor();
  await until(() => button('AI レビュー') !== undefined, '入口');
  const from = TEXT.lastIndexOf('鍵');
  await act(async () => {
    view().focus();
    view().dispatch({ selection: { anchor: from, head: TEXT.length } });
  });
  const inToolbar = () =>
    [...document.querySelectorAll<HTMLElement>('[role=toolbar] button')].find(
      (b) => b.textContent === 'AI レビュー',
    );
  await until(() => inToolbar() !== undefined, 'ツールバーの入口');
  await act(async () => inToolbar()?.click());
  for (const again of [false, true]) {
    if (again) await press('AI レビュー');
    await until(() => button('レビューを依頼')?.ariaDisabled !== 'true', '依頼できる');
    expect(dialog()).toContain('レビューする文鍵をを回す。');
    await press('レビューを依頼');
    await shows('レビューできませんでした');
    expect(api.reviews.start.mock.lastCall?.[0].body.scope).toEqual({
      start: from,
      end: TEXT.length,
    });
    expect(api.reviews.cancel).toHaveBeenCalledTimes(again ? 2 : 1);
  }
  await press('AI レビュー');
  await shows('連携プログラムが見つかりません。');
});

it('応答を待つ間に閉じたら、PC に渡さずに取り消す', async () => {
  let answer: () => void = () => {};
  api.reviews.start.mockImplementation(
    ({ body }) =>
      new Promise((resolve) => {
        answer = () => {
          server = started(body);
          resolve({ review: server, secret: 's' });
        };
      }),
  );
  await openEditor();
  await openForm();
  await press('レビューを依頼');
  await until(() => api.reviews.start.mock.calls.length === 1, '頼む');
  await press('キャンセル');
  await act(async () => answer());
  await until(() => api.reviews.cancel.mock.calls.length === 1, '取り消す');
  expect(asks.some(({ type }) => type === 'review')).toBe(false);
  expect(button('AI レビュー')).toBeDefined();
});

it('ほかの画面で先に変わっていたら頼まず、最新の下書きに合わせて、もう一度押すとその版で頼む', async () => {
  const latest = saved(5, `${TEXT}\n追記。`);
  api.reviews.start.mockRejectedValueOnce(
    new ORPCError('CONFLICT', { defined: true, status: 409, data: { current: latest } }),
  );
  await openEditor();
  await openForm();
  await press('レビューを依頼');
  await shows('ほかの画面で下書きが変更されたため、依頼しませんでした。');
  expect(view().state.doc.toString()).toContain('追記。');
  await press('レビューを依頼');
  await until(() => api.reviews.start.mock.calls.length === 2, 'もう一度頼む');
  expect(api.reviews.start.mock.lastCall?.[0].headers).toEqual({ 'if-match': '"5"' });
});

it('中止すると、依頼を取り消して PC の AI も止める。届かなければ、中止できたと言わない', async () => {
  await openEditor();
  await openForm();
  await press('レビューを依頼');
  await press('AI レビュー中…');
  await shows('Codex CLI がレビューしています。');
  api.reviews.cancel.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await press('レビューを中止');
  await shows('レビューを中止できたかどうかを確認できませんでした。');
  await press('レビューを中止');
  await until(() => button('AI レビュー') !== undefined, '元に戻る');
  expect(asks.filter(({ type }) => type === 'stop')).toHaveLength(2);
  expect(document.body.textContent).not.toContain('レビューできませんでした');
});

it('離れている間に失敗した依頼は、開き直したときに知らせる。CLI がなければ導入の手順へ案内する', async () => {
  server = started({ agent: 'copilot', focus: [], instruction: null, scope: null });
  end({ kind: 'failed', at: AT, failure: 'cli_not_found' });
  await openEditor();
  await shows('レビューできませんでした');
  await press('AI レビュー');
  expect(dialog()).toContain('GitHub Copilot CLI が見つかりませんでした。');
  expect(document.querySelector('[role=dialog] a')?.getAttribute('href')).toBe(
    '/settings/tokens#ai-review',
  );
});

it('選んだ文のレビューが、進み具合を見ている間に失敗しても、開き直したあとでも、全文に替えずにやり直せる', async () => {
  const scope = { start: TEXT.lastIndexOf('鍵'), end: TEXT.length };
  server = started({ agent: 'codex', focus: [], instruction: null, scope });
  await openEditor();
  await press('AI レビュー中…');
  await shows('Codex CLI がレビューしています。');
  end({ kind: 'failed', at: AT, failure: 'signed_out' });
  await act(async () => window.dispatchEvent(new Event('focus')));
  await shows('Codex CLI にログインしていません。');
  expect(dialog()).toContain('レビューする文鍵をを回す。');
  await press('キャンセル');
  await openForm();
  answers.review = { ok: false, trouble: 'host_failed' };
  await press('レビューを依頼');
  await shows('レビューできませんでした');
  expect(api.reviews.start.mock.calls[0]?.[0].body.scope).toEqual(scope);
  // 全文にするのは、自分で切り替えたときだけ
  await openForm();
  await press('全文に切り替える');
  expect(document.activeElement?.textContent).toBe('下書きの全文をレビューします。');
  // 続けて入力しても、フォーカスは欄に残る
  const typo = [...document.querySelectorAll('label')].find((l) => l.textContent === '誤字');
  const box = typo?.querySelector('button');
  await act(async () => {
    box?.focus();
    box?.click();
  });
  expect(document.activeElement).toBe(box);
  await press('レビューを依頼');
  await until(() => api.reviews.start.mock.calls.length === 2, 'もう一度頼む');
  expect(api.reviews.start.mock.calls[1]?.[0].body.scope).toBeNull();
});

it('先に閉じた依頼の応答が遅れて途切れても、あとで頼んだレビューは取り消さない', async () => {
  let fail: () => void = () => {};
  api.reviews.start.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = () => reject(new TypeError('Failed to fetch'));
      }),
  );
  await openEditor();
  await openForm();
  await press('レビューを依頼');
  await until(() => api.reviews.start.mock.calls.length === 1, '頼む');
  await press('キャンセル');
  await openForm();
  await press('レビューを依頼');
  await shows('AI レビュー中…');
  const reads = api.reviews.latest.mock.calls.length;
  await act(async () => fail());
  await until(() => api.reviews.latest.mock.calls.length > reads, '確かめる');
  await act(async () => {});
  expect(api.reviews.cancel).not.toHaveBeenCalled();
  expect(button('AI レビュー中…')).toBeDefined();
});

it('頼む前の保存で食い違ったら、閉じて食い違いを見せ、頼まなかったことも知らせる', async () => {
  api.notes.update.mockRejectedValue(
    new ORPCError('CONFLICT', {
      defined: true,
      status: 409,
      data: { current: saved(5, 'ほかの画面で書いた文。') },
    }),
  );
  await openEditor();
  await openForm();
  await act(async () => view().dispatch({ changes: { from: 0, insert: '前置き。' } }));
  await press('レビューを依頼');
  await shows('依頼しませんでした');
  await until(() => dialog() === '', '閉じる');
  expect(document.body.textContent).toContain('依頼しませんでした');
  expect(api.reviews.start).not.toHaveBeenCalled();
});

it('保存できない間は頼まず、依頼の画面を開いたまま知らせる', async () => {
  api.notes.update.mockRejectedValue(new TypeError('Failed to fetch'));
  await openEditor();
  await openForm();
  await act(async () => view().dispatch({ changes: { from: 0, insert: '前置き。' } }));
  await press('レビューを依頼');
  await until(() => dialog().includes('依頼しませんでした'), '知らせる');
  expect(api.reviews.start).not.toHaveBeenCalled();
});

it('応答を待つ間にほかのページへ移ったら、PC に渡さずに取り消す', async () => {
  let answer: () => void = () => {};
  api.reviews.start.mockImplementationOnce(
    ({ body }) =>
      new Promise((resolve) => {
        answer = () => {
          server = started(body);
          resolve({ review: server, secret: 's' });
        };
      }),
  );
  await openEditor();
  await openForm();
  await press('レビューを依頼');
  await until(() => api.reviews.start.mock.calls.length === 1, '頼む');
  await close();
  close = async () => {};
  answer();
  await until(() => api.reviews.cancel.mock.calls.length === 1, '取り消す');
  expect(asks.some(({ type }) => type === 'review')).toBe(false);
});

it('連携プログラムが起動しなければ、頼む前に、インストールし直すよう案内する', async () => {
  answers.agents = { ok: false, trouble: 'host_failed' };
  await openEditor();
  await press('AI レビュー');
  await shows(
    '連携プログラムが応答しませんでした。手順に沿って、もう一度インストールしてください。',
  );
  expect(dialog()).toContain('インストールの手順を開く');
});

it('頼んだ応答だけが届かなければ、受け付けられていた依頼を取り消し、レビュー中と出さない', async () => {
  api.reviews.start.mockImplementationOnce(async ({ body }) => {
    server = started(body);
    throw new TypeError('Failed to fetch');
  });
  await openEditor();
  await openForm();
  // 途切れたままか、まだ受け付けの途中なら、次に読むときに取り消す
  api.reviews.latest
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce({ review: null });
  await press('レビューを依頼');
  await shows('依頼できたかどうかを確認できませんでした。');
  expect(server?.state.kind).toBe('running');
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(server?.state.kind).toBe('running');
  await act(async () => window.dispatchEvent(new Event('focus')));
  await until(() => server?.state.kind === 'canceled', '取り消す');
  expect(asks.some(({ type }) => type === 'review')).toBe(false);
  expect(button('AI レビュー')).toBeDefined();
});

it('保存で初めて秘密情報が見つかったら、警告を見せてから頼む', async () => {
  const finding = {
    revision: null,
    place: 'markdown' as const,
    line: 1,
    ruleId: 'aws-access-token',
    description: 'AWS のアクセスキー',
    excerpt: 'AKIA…',
  };
  api.notes.update.mockImplementation(async ({ body }) => ({
    ...saved(3),
    ...body,
    secrets: { complete: true, findings: [finding] },
  }));
  await openEditor();
  await openForm();
  await act(async () => view().dispatch({ changes: { from: 0, insert: 'AKIA' } }));
  await press('レビューを依頼');
  await until(() => dialog().includes('まだ依頼していません'), '止まる');
  expect(dialog()).toContain('AKIA…');
  expect(api.reviews.start).not.toHaveBeenCalled();
  await press('レビューを依頼');
  await until(() => api.reviews.start.mock.calls.length === 1, '見たあとは頼む');
});

it('食い違いの応答が遅れて届いても、そのあとで合わせた新しい下書きを、古いものに戻さない', async () => {
  let refuse: () => void = () => {};
  api.reviews.start.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        refuse = () =>
          reject(
            new ORPCError('CONFLICT', {
              defined: true,
              status: 409,
              data: { current: saved(5, '途中の版。') },
            }),
          );
      }),
  );
  const latest = { ...saved(6, '新しい版。'), coEditors: [HANAKO] };
  api.notes.getDraft.mockResolvedValue(latest);
  await openEditor({ ...saved(2), coEditors: [HANAKO] });
  await openForm();
  await press('レビューを依頼');
  await until(() => api.reviews.start.mock.calls.length === 1, '頼む');
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  await until(() => view().state.doc.toString() === '新しい版。', '新しい版に合わせる');
  await act(async () => refuse());
  await shows('ほかの画面で下書きが変更されたため、依頼しませんでした。');
  expect(view().state.doc.toString()).toBe('新しい版。');
});

it('レビュー中に食い違っても、中止できる', async () => {
  server = started({ agent: 'codex', focus: [], instruction: null, scope: null });
  api.notes.update.mockRejectedValue(
    new ORPCError('CONFLICT', {
      defined: true,
      status: 409,
      data: { current: saved(5, 'ほかの画面で書いた文。') },
    }),
  );
  await openEditor();
  await shows('AI レビュー中…');
  await act(async () => view().dispatch({ changes: { from: 0, insert: '前置き。' } }));
  await press('AI レビュー中…');
  await act(async () => autosave());
  await until(() => api.notes.update.mock.calls.length > 0, '保存する');
  await act(async () => {});
  await press('レビューを中止');
  await until(() => server?.state.kind === 'canceled', '取り消す');
  await until(() => dialog() === '', '閉じる');
  expect(button('AI レビュー')?.ariaDisabled).toBe('true');
});

it('応答が届かない依頼が続いても、前に受け付けられていた依頼を取り消す', async () => {
  api.reviews.start
    .mockImplementationOnce(async ({ body }) => {
      server = started(body);
      throw new TypeError('Failed to fetch');
    })
    .mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await openEditor();
  await openForm();
  api.reviews.latest.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await press('レビューを依頼');
  await shows('依頼できたかどうかを確認できませんでした。');
  const typo = [...document.querySelectorAll('label')].find((l) => l.textContent === '誤字');
  await act(async () => typo?.querySelector('button')?.click());
  await press('レビューを依頼');
  await until(() => server?.state.kind === 'canceled', '取り消す');
  expect(button('AI レビュー')).toBeDefined();
});

it('開いている間に拡張が答えなくなったら、頼まずに、再読み込みを案内する', async () => {
  await openEditor();
  await openForm();
  await unanswered(() => press('レビューを依頼'));
  expect(asks.at(-1)?.type).toBe('hello');
  await shows('拡張機能が応答しませんでした。');
  expect(api.reviews.start).not.toHaveBeenCalled();
});

it('応答を待つ間に同じ版を読み直していても、食い違いで届いた新しい下書きに合わせる', async () => {
  let refuse: () => void = () => {};
  api.reviews.start.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        refuse = () =>
          reject(
            new ORPCError('CONFLICT', {
              defined: true,
              status: 409,
              data: { current: saved(5, '新しい版。') },
            }),
          );
      }),
  );
  const shared = { ...saved(2), coEditors: [HANAKO] };
  api.notes.getDraft.mockResolvedValue({ ...shared });
  await openEditor(shared);
  await openForm();
  await press('レビューを依頼');
  await until(() => api.reviews.start.mock.calls.length === 1, '頼む');
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  await until(() => api.notes.getDraft.mock.calls.length > 0, '読み直す');
  await act(async () => {});
  await act(async () => refuse());
  await shows('ほかの画面で下書きが変更されたため、依頼しませんでした。');
  expect(view().state.doc.toString()).toBe('新しい版。');
});

it('同じ依頼の応答が 2 度届かなくても、取り消したあとで、ほかのタブから頼んだものは取り消さない', async () => {
  api.reviews.start
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await openEditor();
  await openForm();
  for (const times of [1, 2]) {
    await press('レビューを依頼');
    await until(() => api.reviews.start.mock.calls.length === times, '頼む');
    await shows('依頼できたかどうかを確認できませんでした。');
  }
  const same = started({ agent: 'codex', focus: [], instruction: null, scope: null });
  server = same;
  await act(async () => window.dispatchEvent(new Event('focus')));
  await until(() => server?.state.kind === 'canceled', '取り消す');
  server = { ...same, id: 'r2', createdAt: '2027-01-01T00:05:00.000Z' };
  await act(async () => window.dispatchEvent(new Event('focus')));
  await shows('AI レビュー中…');
  expect(api.reviews.cancel).toHaveBeenCalledTimes(1);
});
