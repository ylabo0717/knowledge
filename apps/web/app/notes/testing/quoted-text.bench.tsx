// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import { CommentQuotation, QuoteSources } from '../[id]/quote-comment';

const getRevision = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', () => ({ browserApi: { revisions: { get: getRevision } } }));

const html = `<h2>AB</h2>${'<p>10</p>'.repeat(300)}`;
const comments = Array.from({ length: 20 }, (_, index) => ({
  deleted: false as const,
  quote: { revision: 1, exact: '10', prefix: '', suffix: '', start: 3 + index * 3 },
}));

/**
 * 長文（300段落）に同じ版の別の箇所を指す引用が20件あるとき、出典の一覧を表示する手間を測る。
 * 同じ版なら追記を確かめる全文照合が要らない。繰り返し測って同じ版のほうが追記後より
 * 明らかに遅ければ、不要な読み直しを調べる。両者の範囲が重なるときは差を判断しない。
 * 版の取得を模擬するので、書き込み画面を調べる agent-operations.test.ts と区別して testing に置く。
 * CI では走らせず pnpm --filter @knowledge/web bench で測る。DOM を毎回作り直すので手元の試行を5回に絞る。
 */
test('Quote sources for 20 comments on 300 paragraphs', async ({ bench }) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  getRevision.mockResolvedValue({ number: 1, html });
  const page = document.body.appendChild(document.createElement('main'));
  const body = page.appendChild(document.createElement('div'));
  body.className = 'note-body';
  body.setAttribute('data-heading-links', '');
  const holder = page.appendChild(document.createElement('div'));
  const root = createRoot(holder);
  try {
    for (const revision of [1, 2]) {
      page.dataset.noteRevision = String(revision);
      body.innerHTML = revision === 1 ? html : `${html}<p>xx</p>`;
      await bench(revision === 1 ? 'same revision' : 'appended revision', async () => {
        await act(async () =>
          root.render(
            <WithMessages>
              <QuoteSources noteId="n1" comments={comments}>
                {comments.map(({ quote }) => (
                  <CommentQuotation key={quote.start} noteId="n1" quote={quote} />
                ))}
              </QuoteSources>
            </WithMessages>,
          ),
        );
        expect(
          [...holder.querySelectorAll('[role=status] span')].map((el) => el.textContent),
        ).toEqual(comments.map(() => 'AB'));
        await act(async () => root.render(null));
      }).run({ iterations: 5, time: 0, warmupIterations: 1, warmupTime: 0 });
    }
  } finally {
    await act(async () => root.unmount());
    page.remove();
    vi.unstubAllGlobals();
  }
});
