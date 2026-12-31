// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../i18n/testing';
import type { Book } from '../lib/api';
import { BookForm } from './books/book-form';
import { SuccessorPicker } from './notes/[id]/successor-picker';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }) }));
const sent = vi.hoisted(() => [] as unknown[]);
const data = vi.hoisted(() => ({ stale: false, blank: false, fail: false, denied: false }));
const choices = [3, 4].map((n) => ({
  id: `note-${n}`,
  number: n + 10,
  revision: n + 2,
  title: '交通費',
  excerpt: `上限${n}万円`,
  author: { id: 'u', handle: 'sato', displayName: '佐藤', disabled: false },
  status: 'normal',
  visibility: 'public',
  updatedAt: '時点1',
}));
vi.mock('../lib/api', () => ({
  browserApi: {
    search: async () => ({
      results: data.blank ? choices.map((c) => ({ ...c, title: '' })) : choices,
      nextCursor: null,
    }),
    notes: {
      changeStatus: async (input: unknown) => {
        sent.push(input);
        if (data.denied) throw new ORPCError('NOT_FOUND', { defined: true, status: 404 });
        if (data.fail) throw new TypeError();
        return { status: 'outdated', successor: choices[0] };
      },
      get: async () => ({ updatedAt: data.stale ? '時点2' : '時点1' }),
    },
    books: {
      create: async ({ body }: { body: { outline: { id: string }[] } }) => {
        sent.push(body.outline);
        return { ...body, id: 'book', version: 1, noteIds: body.outline.map((e) => e.id) };
      },
    },
  },
}));

oracleProperty({
  id: 'same-title-choice',
  owns: [
    'app/note-finder.tsx#NoteFinder',
    'app/note-finder.tsx#numberedTitle',
    'app/note-finder.tsx#SelectionLink',
    'app/notes/[id]/successor-picker.tsx#SuccessorPicker',
    'app/books/book-form.tsx#BookForm',
    'app/books/book-rows.tsx#BookRows',
    'app/books/book-rows.tsx#NoteCell',
  ],
  law: {
    statement:
      '候補を番号と抜粋で識別し、本文の確認までは保存しない。確定した後継または並べ替えた章だけを確認した版で送る。',
    authority: '#347 O08・#358 R14',
    limits:
      '同じ著者とタイトルの公開ノート2件。無題、通信断、章の改訂時と保存後に片方が読めない場合を含む。別タブでの閲覧と実際の保存結果はブラウザーで照合する。',
  },
  histories: [3, 4].flatMap((first) =>
    ['取消', '通信断', '閲覧不可', '削除通信断', '後継', '選び直し', '移動', '除外', '改訂'].map(
      (action) => ({
        first,
        action,
      }),
    ),
  ),
  label: ({ first, action }) => `${first}万円・${action}`,
  model: ({ first, action }) => {
    const other = first === 3 ? 4 : 3;
    const label = first === 4 ? '無題' : '交通費';
    const preview = (n: number) => [
      `#${n + 10} ${label}`,
      `/notes/note-${n}/revisions/${n + 2}?view=full`,
      '_blank',
      `#${n + 10} ${label} の本文を新しいタブで開く`,
    ];
    const chapter = (n: number) => ({ kind: 'note', id: `note-${n}`, revision: n + 2 });
    const n = action === '選び直し' ? other : first;
    const book = ['移動', '除外', '改訂'].includes(action);
    const order =
      action === '移動'
        ? [other, first]
        : action === '除外'
          ? [other]
          : action === '取消'
            ? []
            : [n];
    return {
      候補: [true, true],
      確認: book
        ? `「#${first + 10} ${label}」を最後に追加しました`
        : [
            true,
            true,
            `このノートを読む人に、代わりに「#${first + 10} ${label}」を読むよう案内する`,
          ],
      取消後の焦点: action === '取消' ? true : null,
      確定後の焦点: book || action === '取消' ? null : action !== '削除通信断',
      確定操作の残り: action === '通信断',
      改訂の案内:
        action === '閲覧不可'
          ? 'ノートが見つからないか、閲覧する権限がありません'
          : action === '通信断' || action === '削除通信断'
            ? 'リンクを変更できませんでした。もう一度試してください。'
            : action === '改訂'
              ? `「#${first + 10} ${label}」が変更されたか、読めなくなりました。追加する場合は選び直してください。`
              : null,
      最後の案内: action === '後継' ? '' : null,
      再訪: action === '移動' ? [`/notes/note-${other}`, '読めないノート'] : null,
      最初: [preview(first)],
      確定前: order.map(preview),
      先行送信: [],
      送信:
        action === '取消' || action === '改訂'
          ? []
          : action === '削除通信断'
            ? [{ id: 'old', successorId: null, expectedSuccessorId: 'previous' }]
            : action === '移動' || action === '除外'
              ? [order.map(chapter)]
              : [
                  {
                    id: 'old',
                    successorId: `note-${n}`,
                    expectedSuccessorId: null,
                    successorRevision: n + 2,
                  },
                ],
    };
  },
  driver: async ({ first, action }, observe) => {
    const other = first === 3 ? 4 : 3;
    const label = first === 4 ? '無題' : '交通費';
    sent.length = 0;
    data.blank = first === 4;
    const remove = action === '削除通信断';
    data.fail = action === '通信断' || remove;
    data.denied = action === '閲覧不可';
    data.stale = action === '改訂';
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const links = () =>
      [...host.querySelectorAll('a[target]')].map((a) => [
        a.textContent,
        a.getAttribute('href'),
        a.getAttribute('target'),
        a.getAttribute('aria-label'),
      ]);
    const click = async (name: string) =>
      act(async () => {
        const b = [...host.querySelectorAll('button')].find(
          (b) => (b.getAttribute('aria-label') ?? b.textContent) === name,
        );
        b?.focus();
        b?.click();
      });
    async function select(n: number) {
      const input = host.querySelector<HTMLInputElement>('input[role=combobox]');
      await act(async () => {
        input?.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          input,
          '上限',
        );
        input?.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      const rows = [...document.querySelectorAll<HTMLElement>('[role=option]')];
      const options = rows.map(
        (r, i) =>
          r.textContent.includes(`#${13 + i} ${label}`) &&
          r.textContent.includes(`上限${3 + i}万円`),
      );
      await act(async () => rows.find((r) => r.textContent.includes(`#${10 + n}`))?.click());
      return options;
    }
    let value: unknown;
    try {
      const book = action === '移動' || action === '除外' || action === '改訂';
      await act(async () =>
        root.render(
          <WithMessages>
            {book ? (
              <BookForm book={null} userId="u" />
            ) : (
              <SuccessorPicker id="old" successorId={remove ? 'previous' : null} />
            )}
          </WithMessages>,
        ),
      );
      const title = host.querySelector<HTMLInputElement>('input[name=title]');
      await act(async () => {
        if (title) title.value = '教材';
      });
      const options = await select(first);
      const initial = links();
      const summary = book
        ? host.querySelector('[role=status].sr-only')?.textContent
        : [
            host.textContent.includes('佐藤'),
            host.textContent.includes(`上限${first}万円`),
            [...host.querySelectorAll('button[data-agent-confirm]')]
              .at(-1)
              ?.getAttribute('data-agent-confirm'),
          ];
      if (action === '取消') await click('キャンセル');
      const focused =
        action === '取消'
          ? document.activeElement === host.querySelector('input[role=combobox]')
          : null;
      if (action === '移動' || action === '除外' || action === '選び直し') await select(other);
      if (action === '移動') await click(`「#${10 + other} ${label}」を上へ移動`);
      if (action === '除外') await click(`「#${10 + first} ${label}」を本から外す`);
      const before = links();
      const early = [...sent];
      if (action !== '取消')
        await click(book ? '保存する' : remove ? 'リンクを削除' : 'リンクを表示');
      const focusAfter =
        book || action === '取消'
          ? null
          : document.activeElement === host.querySelector('input[role=combobox]');
      const remaining = [...host.querySelectorAll('button')].some(
        (b) => b.textContent === 'リンクを表示',
      );
      const error = host.querySelector('[role=alert]')?.textContent ?? null;
      if (action === '後継') await select(other);
      const result = action === '後継' ? host.querySelector('p[role=status]')?.textContent : null;
      let reopened = null;
      if (action === '移動') {
        const id = `note-${other}`;
        const noteIds = [id, 'lost'];
        const saved = {
          id: 'book',
          version: 1,
          title: '教材',
          visibility: 'private',
          noteIds,
          notes: [
            {
              id,
              number: 10 + other,
              title: data.blank ? '' : '交通費',
              author: choices[0]?.author,
              visibility: 'public',
              status: 'normal',
            },
          ],
          outline: noteIds.map((id) => ({ kind: 'note', id })),
        } as unknown as Book;
        await act(async () =>
          root.render(
            <WithMessages>
              <BookForm key="edit" book={saved} userId="u" />
            </WithMessages>,
          ),
        );
        reopened = [...host.querySelectorAll('ol li p.font-semibold')].map(
          (p) => p.querySelector('a')?.getAttribute('href') ?? p.textContent,
        );
      }
      value = {
        候補: options,
        確認: summary,
        取消後の焦点: focused,
        確定後の焦点: focusAfter,
        確定操作の残り: remaining,
        改訂の案内: error,
        最後の案内: result,
        再訪: reopened,
        最初: initial,
        確定前: before,
        先行送信: early,
        送信: [...sent],
      };
    } catch (error) {
      value = { 例外: String(error) };
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
    observe('選択', value);
  },
  check: (_, trace, expected) => differs('選択', '本文と保存先', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '同名の別の後継を送る',
      history: { enumerated: '3万円・選び直し' },
      law: '本文と保存先',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: {
            ...(o.value as object),
            送信: [
              { id: 'old', successorId: 'note-3', expectedSuccessorId: null, successorRevision: 5 },
            ],
          },
        })),
    },
  ],
});
