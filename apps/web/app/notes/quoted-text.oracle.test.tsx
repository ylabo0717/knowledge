// @vitest-environment jsdom

import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { vi } from 'vitest';
import { jaErrorText, WithMessages, wordsIn } from '../../i18n/testing';
import type { CommentQuote } from '../../lib/body-quote';
import { type CommentCreate, commentSender } from '../../lib/comment-sender';
import { CommentQuotation, QuotedText } from './[id]/quote-comment';

const common = { exact: '旧100円 新200円', prefix: '', suffix: '', revision: 1 };
const styles: { name: string; strikes?: CommentQuote['strikes']; html: string }[] = [
  { name: '有効', html: '旧100円 新200円' },
  { name: '旧のみ取消', strikes: [[1, 5]], html: '旧<del>100円</del> 新200円' },
  {
    name: '両方取消',
    strikes: [
      [1, 5],
      [7, 11],
    ],
    html: '旧<del>100円</del> 新<del>200円</del>',
  },
];
oracleProperty({
  id: 'quoted-text',
  owns: ['lib/comment-sender.ts#contentKey', 'app/notes/[id]/quote-comment.tsx#QuotedText'],
  law: {
    statement:
      '引用時の取消線だけを付ける。同じ文でも、位置や取消線が違う投稿を、応答を失った投稿と同一視しない。',
    authority: 'GitHub #352 Q01・Q03 と POST /notes/{id}/comments の Idempotency-Key',
    limits: '同じ投稿欄で応答を失い、最初の内容に戻したあと引用を外す。文字の前後と版は同じ。',
  },
  histories: styles.flatMap((style) => [undefined, 0, 15].map((start) => ({ style, start }))),
  label: ({ style, start }) => [style.name, start ?? '位置なし'].join('・'),
  model: ({ style, start }) => ({
    html: style.html,
    keys: [
      1,
      start === undefined && style.name === '有効' ? 1 : 2,
      1,
      start === undefined && style.name === '有効' ? 2 : 3,
    ],
  }),
  driver: async ({ style, start }, observe) => {
    let result: unknown;
    try {
      const keys: number[] = [];
      let issued = 0;
      const send = commentSender(
        (async ({ headers }) => {
          keys.push(Number(headers?.['idempotency-key']));
          throw new Error('offline');
        }) as CommentCreate,
        () => String(++issued),
        wordsIn('Comments'),
        jaErrorText,
      );
      const quote = { ...common, start, strikes: style.strikes };
      for (const chosen of [common, quote, common, null]) {
        await send({ noteId: 'n1', body: '確認', parentId: null, quote: chosen });
      }
      result = { html: renderToStaticMarkup(<QuotedText quote={quote} />), keys };
    } catch (error) {
      result = { 例外: String(error) };
    }
    observe('引用と再送', result);
  },
  check: (_, trace, expected) =>
    differs('引用と再送', '表示と同一性', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '取消線なし',
      history: { enumerated: '旧のみ取消・0' },
      law: '表示と同一性',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), html: common.exact } })),
    },
    {
      name: '位置が違っても再送とする',
      history: { enumerated: '有効・15' },
      law: '表示と同一性',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), keys: [1, 1, 1, 3] } })),
    },
  ],
});

const list = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({ browserApi: { revisions: { list } } }));
oracleProperty({
  id: 'quote-navigation',
  owns: ['app/notes/[id]/quote-comment.tsx#CommentQuotation'],
  law: {
    statement:
      '同じ版なら二つ目の単価へ移る。位置が確かめられない場合は、引用元の版を読める人だけにリンクを出す。',
    authority: 'GitHub #352 Q01・Q02 と web-comments-quote の引用元リンク',
    limits: '候補は同文二つ。版への権限は一覧の応答で与え、ブラウザーの描画位置は含めない。',
  },
  histories: ['同版', '改訂', '版不明', '本文なし'].flatMap((page) =>
    [true, false].map((read) => ({ page, read })),
  ),
  label: ({ page, read }) => page + (read ? '・許可' : '・非公開'),
  model: ({ page, read }) => ({
    移動先: page === '同版' ? 'B百円' : null,
    リンク: page !== '同版' && read,
    引用: '百円',
    案内: page !== '同版',
  }),
  driver: async ({ page, read }, observe) => {
    list.mockResolvedValue({ revisions: read ? [{ number: 1 }] : [] });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('scrollBy', () => {});
    const rect = Range.prototype.getBoundingClientRect;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    const holder = document.createElement('div');
    document.body.append(holder);
    const root = createRoot(holder);
    let result: unknown;
    try {
      await act(async () =>
        root.render(
          <WithMessages>
            <main data-note-revision={page === '版不明' ? undefined : page === '同版' ? 1 : 2}>
              {page !== '本文なし' && (
                <div className="note-body" data-heading-links>
                  <p>A百円</p>
                  <p>B百円</p>
                </div>
              )}
              <CommentQuotation
                noteId="n1"
                quote={{ exact: '百円', prefix: 'B', suffix: '', start: 5, revision: 1 }}
              />
            </main>
          </WithMessages>,
        ),
      );
      await act(async () => holder.querySelector('button')?.click());
      result = {
        移動先: holder.querySelector('p:focus')?.textContent ?? null,
        リンク: !!holder.querySelector('a'),
        引用: holder.querySelector('button span:last-child')?.textContent,
        案内: !!holder.querySelector('[role=status] span'),
      };
    } catch (error) {
      result = { 例外: String(error) };
    } finally {
      await act(async () => root.unmount());
      holder.remove();
      Range.prototype.getBoundingClientRect = rect;
      vi.unstubAllGlobals();
    }
    observe('クリック後', result);
  },
  check: (_, trace, expected) =>
    differs('クリック後', '位置と版', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '非公開版へのリンクを出す',
      history: { enumerated: '改訂・非公開' },
      law: '位置と版',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), リンク: true } })),
    },
  ],
});
