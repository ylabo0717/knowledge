// @vitest-environment jsdom

import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { vi } from 'vitest';
import { jaErrorText, WithMessages, wordsIn } from '../../i18n/testing';
import type { CommentQuote } from '../../lib/body-quote';
import { type CommentCreate, commentSender } from '../../lib/comment-sender';
import { CommentQuotation, QuotedText, QuoteSources } from './[id]/quote-comment';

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

const getRevision = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({ browserApi: { revisions: { get: getRevision } } }));
oracleProperty({
  id: 'quote-navigation',
  owns: ['app/notes/[id]/quote-comment.tsx#CommentQuotation'],
  law: {
    statement:
      '同じ版か末尾追記を確かめられたときだけ二つ目の単価へ移る。位置を特定できるかにかかわらず、引用元の版を読める人だけにリンクを出す。',
    authority: 'GitHub #450、#352 Q01・Q02 と web-comments-quote の引用元リンク',
    limits:
      '金額とその直前32文字が同じ二つの節で、改訂後に金額や節が消える場合も調べる。版の権限は全文応答で与え、スクロール量は扱わない。',
  },
  histories: [
    '同版',
    '改訂',
    '版不明',
    '本文なし',
    '末尾追記',
    '前の節の改訂',
    '元の節を削除',
    '元の金額を改訂',
    '同じ位置に別の節',
    '前後の不一致',
    '取消線の不一致',
    '照合後に改訂',
    '追記部分にしかない位置',
    '古い画面',
    '位置のない同文',
  ].flatMap((page) => [true, false].map((read) => ({ page, read }))),
  label: ({ page, read }) => page + (read ? '・許可' : '・非公開'),
  model: ({ page, read }) => ({
    移動先: page === '同版' || (page === '末尾追記' && read) ? 'B' : null,
    リンク: read,
    引用: '百円',
    案内: page !== '同版' && !(page === '末尾追記' && read),
  }),
  driver: async ({ page, read }, observe) => {
    // 引用に残る直前32文字も同じにして、移った段落の金額だけでは節を判別できなくする。
    const prefix = '見積条件'.repeat(8);
    const price = `${prefix}百円`;
    const start = `A\n${price}\nB\n${prefix}`.length;
    const extra = `A\n${price}\nB\n${price}\n${prefix}`.length;
    if (read)
      getRevision.mockResolvedValue({
        number: page === '古い画面' ? 3 : 1,
        html: page === '改訂' ? undefined : `<h2>A</h2><p>${price}</p><h2>B</h2><p>${price}</p>`,
      });
    else getRevision.mockRejectedValue(new Error('NOT_FOUND'));
    const quote = {
      exact: '百円',
      prefix: page === '前後の不一致' ? 'C' : prefix,
      suffix: '',
      start:
        page === '位置のない同文' ? undefined : page === '追記部分にしかない位置' ? extra : start,
      revision: page === '古い画面' ? 3 : 1,
      strikes: page === '取消線の不一致' ? [[0, 2] as [number, number]] : [],
    };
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
                  <h2>{page === '前の節の改訂' ? 'C' : 'A'}</h2>
                  <p>{price}</p>
                  {page !== '元の節を削除' && (
                    <>
                      <h2>{page === '同じ位置に別の節' ? 'C' : 'B'}</h2>
                      <p>{page === '元の金額を改訂' ? `${prefix}千円` : price}</p>
                    </>
                  )}
                  {page !== '同版' && <p>{page === '追記部分にしかない位置' ? price : '追加'}</p>}
                </div>
              )}
              <QuoteSources noteId="n1" comments={[{ deleted: false, quote }]}>
                <CommentQuotation noteId="n1" quote={quote} />
              </QuoteSources>
            </main>
          </WithMessages>,
        ),
      );
      if (page === '照合後に改訂')
        holder.querySelector('main')?.setAttribute('data-note-revision', '3');
      await act(async () => holder.querySelector('button')?.click());
      const target = holder.querySelector('.note-body :focus');
      result = {
        移動先: target ? (target.previousElementSibling?.textContent ?? '節なし') : null,
        リンク: !!holder.querySelector('a'),
        引用: holder.querySelector('button span:last-child')?.textContent,
        案内: holder
          .querySelector('[role=status]')
          ?.textContent?.includes(wordsIn('Comments')('quoteMissing')),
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
    { name: '追記だけでも移動を止める', page: '末尾追記・許可', wrong: { 移動先: null } },
    { name: '同じ金額の先の節に移る', page: '末尾追記・許可', wrong: { 移動先: 'A' } },
    { name: '削除後に残った節へ移る', page: '元の節を削除・許可', wrong: { 移動先: 'A' } },
    { name: '元の位置を別の節に使う', page: '同じ位置に別の節・許可', wrong: { 移動先: 'C' } },
    { name: '非公開版へのリンクを出す', page: '改訂・非公開', wrong: { リンク: true } },
  ].map(({ name, page, wrong }) => ({
    name,
    history: { enumerated: page },
    law: '位置と版',
    corrupt: (trace) => trace.map((o) => ({ ...o, value: { ...(o.value as object), ...wrong } })),
  })),
});

const table =
  '<h2>一括</h2>\n<table><thead><tr><th>案</th>\n<th>単価</th>\n<th>数量</th></tr></thead>\n<tbody><tr><td>A</td>\n<td>123</td>\n<td>45</td></tr></tbody></table>';
oracleProperty({
  id: 'quote-source',
  owns: [
    'app/notes/[id]/quote-comment.tsx#QuoteSources',
    'app/notes/[id]/quote-comment.tsx#QuotedRow',
    'app/notes/[id]/quote-comment.tsx#CommentQuotation',
  ],
  law: {
    statement:
      '改訂後も引用時の見出しを添える。引用元を読めなければ列も節も版へのリンクも出さず、前の一覧の応答を引き継がない。',
    authority: 'GitHub #352 Q03〜05 と GET /notes/{id}/revisions/{number}',
    limits:
      '同じ版への二つの引用と、別の版への引用。改訂で単価と数量が入れ替わり、引用時の版の取得が成功、失敗または遅れて届く。',
  },
  histories: [
    '許可',
    '拒否',
    '変換不可',
    '遅れて拒否',
    '遅れて許可',
    '再読込で拒否',
    '別の版だけ拒否',
  ].flatMap((result) => ['なし', '一部', '全体', '旧形式'].map((strike) => ({ result, strike }))),
  label: ({ result, strike }) => `${result}・${strike}`,
  model: ({ result, strike }) => {
    const show = ['許可', '遅れて拒否', '別の版だけ拒否'].includes(result);
    const reload = ['遅れて拒否', '遅れて許可', '再読込で拒否'].includes(result);
    const versions = result === '別の版だけ拒否' ? [2, 1] : reload ? [1, 1] : [1];
    return {
      取得: versions.map((number) => ({ id: 'n1', number, render: 'html' })),
      中止: versions.map((_, index) => reload && index === 0),
      全列: show,
      節: show ? '一括' : null,
      リンク: show || result === '変換不可' ? '/notes/n1/revisions/1?view=full' : null,
      引用: show ? ['案 A', '単価 123', '数量 45'] : [],
      元の文: show ? null : 'A\n123\n45',
      取消:
        strike === 'なし' || strike === '旧形式'
          ? []
          : strike === '一部'
            ? ['2']
            : show
              ? ['A', '123', '45']
              : ['A\n123\n45'],
    };
  },
  driver: async ({ result, strike }, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const holder = document.body.appendChild(document.createElement('div'));
    const root = createRoot(holder);
    const quote: CommentQuote = {
      revision: 1,
      exact: 'A\n123\n45',
      prefix: '数量\n',
      suffix: '',
      strikes:
        strike === '旧形式'
          ? undefined
          : strike === 'なし'
            ? []
            : strike === '一部'
              ? [[3, 4]]
              : [[0, 8]],
    };
    const other = { deleted: false as const, quote: { ...quote, revision: 2 } };
    const render = (older = false) =>
      act(async () =>
        root.render(
          <WithMessages>
            <main data-note-revision="2">
              <div className="note-body" data-heading-links>
                <h2>分納</h2>
                <p>A 123 45</p>
              </div>
              <QuoteSources
                noteId="n1"
                comments={[
                  ...(result === '別の版だけ拒否' ? [other] : []),
                  { deleted: true },
                  { deleted: false, quote: null },
                  { deleted: false, quote },
                  { deleted: false, quote: { ...quote } },
                  ...(older ? [other] : []),
                ]}
              >
                <CommentQuotation noteId="n1" quote={quote} />
              </QuoteSources>
            </main>
          </WithMessages>,
        ),
      );
    const response = { number: 1, html: table };
    let finish = () => {};
    let actual: unknown;
    getRevision.mockReset();
    try {
      if (result.startsWith('遅れて')) {
        getRevision.mockImplementationOnce(
          () =>
            new Promise((resolve, reject) => {
              finish = () =>
                result === '遅れて許可' ? resolve(response) : reject(new Error('NOT_FOUND'));
            }),
        );
        await render(true);
      }
      if (result === '再読込で拒否') {
        getRevision.mockResolvedValueOnce(response);
        await render();
      }
      if (result === '別の版だけ拒否') getRevision.mockRejectedValueOnce(new Error('NOT_FOUND'));
      if (['許可', '遅れて拒否', '別の版だけ拒否'].includes(result))
        getRevision.mockResolvedValue(response);
      else if (result === '変換不可') getRevision.mockResolvedValue({ number: 1 });
      else getRevision.mockRejectedValue(new Error('NOT_FOUND'));
      await render();
      await act(async () => finish());
      const content = holder.querySelector('button > span:last-child');
      const rows = [...holder.querySelectorAll('button > span:last-child > span')];
      actual = {
        取得: getRevision.mock.calls.map(([input]) => input),
        中止: getRevision.mock.calls.map(([, options]) => options?.signal?.aborted),
        全列: !content?.classList.contains('line-clamp-3'),
        節: holder.querySelector('[role=status] span')?.textContent ?? null,
        リンク: holder.querySelector('a')?.getAttribute('href') ?? null,
        引用: rows.map((el) => el.textContent),
        元の文: rows.length ? null : content?.textContent,
        取消: [...holder.querySelectorAll('del')].map((el) => el.textContent),
      };
    } catch (e) {
      actual = { 例外: String(e) };
    } finally {
      await act(async () => root.unmount());
      holder.remove();
      vi.unstubAllGlobals();
    }
    observe('出典', actual);
  },
  check: (_, trace, model) => differs('出典', '元の列と閲覧権限', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: '現在の節を表示',
      history: { enumerated: '許可・一部' },
      law: '元の列と閲覧権限',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), 節: '分納' } })),
    },
  ],
});

oracleProperty({
  id: 'quote-refresh',
  owns: [
    'app/notes/[id]/quote-comment.tsx#QuoteSources',
    'app/notes/[id]/quote-comment.tsx#CommentQuotation',
  ],
  law: {
    statement: '返信後は同じ引用の出典を保ち、違うノート、閲覧不可、古い応答を混ぜない。',
    authority: 'GitHub #352 Q04・Q05 とコメント一覧の閲覧権限',
    limits:
      '同じ版と異なる版を引用した一覧を読み直し、1件だけの失敗、権限の変更や応答の追い越しを比較。',
  },
  histories: [
    '返信',
    '本文なし',
    '版2を再取得できない',
    '別ノート',
    '前後を非表示',
    '最初から前後なし',
    '位置のみ',
    '別の文',
    '削除後に再表示',
  ].flatMap((change) =>
    ['許可', '拒否', '遅れて許可', '遅れて拒否'].map((reply) => ({ change, reply })),
  ),
  label: ({ change, reply }) => [change, reply].join('・'),
  model: ({ change, reply }) => ({
    待機: ['返信', '本文なし', '位置のみ', '版2を再取得できない'].includes(change) ? '一括' : null,
    版2の待機:
      change === '版2を再取得できない' ? ['分納', '/notes/n1/revisions/2?view=full'] : null,
    版2の確定: null,
    版2の取得回数: change === '版2を再取得できない' ? 2 : 0,
    版1の列:
      change === '版2を再取得できない' && (reply === '許可' || reply === '遅れて拒否')
        ? ['案 A', '単価 123', '数量 45']
        : [],
    確定:
      reply === '許可' || reply === '遅れて拒否'
        ? change === '別の文' || change === '本文なし'
          ? null
          : '更新'
        : null,
    リンク:
      reply === '許可' || reply === '遅れて拒否'
        ? change === '別ノート'
          ? '/notes/n2/revisions/1?view=full'
          : '/notes/n1/revisions/1?view=full'
        : null,
  }),
  driver: async ({ change, reply }, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const holder = document.body.appendChild(document.createElement('div'));
    const root = createRoot(holder);
    const first = () => holder.querySelector('section');
    const section = () => first()?.querySelector('[role=status] span')?.textContent ?? null;
    const second = () => {
      const source = holder.querySelector('aside [role=status]');
      const heading = source?.querySelector('span')?.textContent;
      const href = source?.querySelector('a')?.getAttribute('href');
      return heading || href ? [heading, href] : null;
    };
    const initial: CommentQuote = {
      revision: 1,
      exact: 'A\n123\n45',
      prefix: '数量\n',
      suffix: '',
    };
    const other = change === '版2を再取得できない' ? { ...initial, revision: 2 } : null;
    const render = (id: string, quote: CommentQuote | null) =>
      act(async () =>
        root.render(
          <WithMessages>
            <QuoteSources
              noteId={id}
              comments={[
                { deleted: false, quote },
                ...(other ? [{ deleted: false, quote: { ...other } }] : []),
                { deleted: false, quote: { revision: 1, exact: '数量', prefix: '', suffix: '' } },
              ]}
            >
              <section>{quote && <CommentQuotation noteId={id} quote={quote} />}</section>
              {other && (
                <aside>
                  <CommentQuotation noteId={id} quote={other} />
                </aside>
              )}
            </QuoteSources>
          </WithMessages>,
        ),
      );
    if (change === '最初から前後なし' || change === '位置のみ') initial.prefix = '';
    if (change === '位置のみ') initial.start = 11;
    const quote = { ...initial };
    const noteId = change === '別ノート' ? 'n2' : 'n1';
    if (change === '前後を非表示') quote.prefix = '';
    if (change === '別の文') quote.exact = '別の文';
    const html = change === '本文なし' ? '' : table.replace('一括', '更新');
    let finish = () => {};
    let actual: unknown;
    try {
      getRevision.mockReset().mockResolvedValueOnce({ number: 1, html: table });
      if (other)
        getRevision
          .mockResolvedValueOnce({ number: 2, html: table.replace('一括', '分納') })
          .mockRejectedValue(new Error('NOT_FOUND'));
      await render('n1', initial);
      if (change === '削除後に再表示') await render('n1', null);
      getRevision.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            finish = () =>
              reply.endsWith('許可')
                ? resolve({
                    number: 1,
                    html: reply === '許可' ? html : table.replace('一括', '古い応答'),
                  })
                : reject(new Error('NOT_FOUND'));
          }),
      );
      await render(noteId, quote);
      const 待機 = section();
      const 版2の待機 = second();
      if (reply.startsWith('遅れて')) {
        if (reply === '遅れて許可') getRevision.mockRejectedValueOnce(new Error('NOT_FOUND'));
        else getRevision.mockResolvedValueOnce({ number: 1, html });
        await render(noteId, { ...quote });
      }
      await act(async () => finish());
      actual = {
        待機,
        確定: section(),
        リンク: first()?.querySelector('a')?.getAttribute('href') ?? null,
        版2の待機,
        版2の確定: second(),
        版2の取得回数: getRevision.mock.calls.filter(([input]) => input.number === 2).length,
        版1の列:
          other || change === '本文なし'
            ? [...holder.querySelectorAll('section button > span:last-child > span')].map(
                (el) => el.textContent,
              )
            : [],
      };
    } catch (error) {
      actual = { 例外: String(error) };
    } finally {
      await act(async () => root.unmount());
      holder.remove();
      vi.unstubAllGlobals();
    }
    observe('一覧', actual);
  },
  check: (_, trace, model) => differs('一覧', '最新の権限', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: '本文なしの応答に前の節を残す',
      history: { enumerated: '本文なし・許可' },
      law: '最新の権限',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), 確定: '一括' } })),
    },
    {
      name: '再取得が終わるまで引用を隠す',
      history: { enumerated: '返信・許可' },
      law: '最新の権限',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), 待機: null } })),
    },
  ],
});
