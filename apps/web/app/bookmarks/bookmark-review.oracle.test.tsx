// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { bookmarkStates } from '../../lib/bookmark-states';
import { BookmarkReview } from './bookmark-review';

const api = vi.hoisted(() => ({ refresh: vi.fn(), reviewBookmark: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => api }));
vi.mock('../../lib/api', () => ({ browserApi: { notes: api } }));

const bookmarkedAt = '2026-12-01T00:00:00.000Z';
const cases = [
  { name: '記録なし', saved: null, reviewed: null, from: null, changed: false, canReview: true },
  { name: '初回', saved: 5, reviewed: null, from: null, changed: false, canReview: false },
  { name: '改訂', saved: 1, reviewed: null, from: 1, changed: true, canReview: true },
  { name: '見直し済み', saved: 1, reviewed: 5, from: null, changed: false, canReview: false },
  { name: '再改訂', saved: 1, reviewed: 3, from: 3, changed: true, canReview: true },
  { name: '旧版非公開', saved: 1, reviewed: null, from: null, changed: true, canReview: true },
  { name: '初確認後', saved: null, reviewed: 2, from: 2, changed: true, canReview: true },
];
oracleProperty({
  id: 'bookmark-review',
  owns: ['app/bookmarks/bookmark-review.tsx#BookmarkReview'],
  law: {
    statement:
      '更新の印は保存か見直しの後の改訂だけに付け、前に読んだ版は見直しが要るときだけ示し、読める比較元だけにリンクする。確認は表示版と保存日時を送り、失敗や再改訂では完了としない。',
    authority: '#353 Q08、ブックマーク一覧の保存版と確認版',
    limits:
      '現在版は5。比較可否と送信の成否はAPIの応答を指定。実際の差分と別端末への反映はブラウザーで確認。',
  },
  histories: cases.flatMap((item) =>
    ['成功', '再改訂', '失敗', '解除'].map((action) => ({ item, action })),
  ),
  label: ({ item, action }) => `${item.name}・${action}`,
  model: ({ item, action }) => {
    const id = action === '失敗' ? 'offline' : 'estimate';
    const sent = item.canReview && action !== '解除';
    return {
      labels: [
        ...(!item.canReview
          ? []
          : item.reviewed
            ? [`バージョン ${item.reviewed} まで見直し済み`]
            : [item.saved ? `保存時はバージョン ${item.saved}` : '保存時のバージョンは不明']),
        ...(item.changed ? ['更新あり（バージョン 5）'] : []),
      ],
      resume: item.saved ? [`/notes/${id}?book=course`, '「新学期」で続きを読む'] : null,
      link: item.from
        ? [`/notes/${id}/revisions/5?from=${item.from}`, `${item.from} から 5 への変更を見る`]
        : null,
      button: item.canReview ? 'バージョン 5 を見直し済みにする' : null,
      request: sent ? [[{ id, bookmarkedAt, revision: 5 }]] : [],
      refresh: sent || action === '解除' ? 1 : 0,
      before: 0,
      hidden: action === '解除' ? true : null,
      error:
        !sent || action === '成功'
          ? null
          : action === '失敗'
            ? '見直しを記録できませんでした。一覧を再読み込みして、もう一度お試しください。'
            : '新しいバージョンがあります。内容を確認してから、もう一度お試しください。',
    };
  },
  driver: async ({ item, action }, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    api.refresh.mockClear();
    api.reviewBookmark.mockReset();
    api.reviewBookmark.mockImplementation(async () => {
      if (action === '失敗') throw new Error('通信断');
      return { reviewed: action === '成功' };
    });
    const root = createRoot(document.body);
    try {
      const toggle = (on: boolean) => bookmarkStates.send('estimate', on, async (v) => v);
      const id = action === '失敗' ? 'offline' : 'estimate';
      if (id === 'estimate') await toggle(true);
      await act(async () =>
        root.render(
          <WithMessages>
            <BookmarkReview
              id={id}
              bookmarkedAt={bookmarkedAt}
              {...(item.saved && { resumeBook: { title: '新学期', id: 'course' } })}
              currentRevision={5}
              savedRevision={item.saved}
              reviewedRevision={item.reviewed}
              compareFrom={item.from}
            />
          </WithMessages>,
        ),
      );
      const anchor = document.querySelector('a[href*="/revisions/"]');
      const resume = document.querySelector('a[href*="?book="]');
      const labels = [...document.querySelectorAll('div > span')].map((s) => s.textContent);
      const button = document.querySelector('button');
      if (action === '解除') {
        await act(async () => {
          bookmarkStates.reconcile([id])([id]);
        });
      }
      const before = api.refresh.mock.calls.length;
      let hidden = null;
      if (action === '解除') {
        await act(async () => {
          await toggle(false);
        });
        hidden = !document.body.textContent;
        await act(async () => {
          await toggle(true);
        });
      } else await act(async () => button?.click());
      observe('カード', {
        labels,
        resume: resume ? [resume.getAttribute('href'), resume.textContent] : null,
        link: anchor ? [anchor.getAttribute('href'), anchor.textContent] : null,
        button: button?.textContent ?? null,
        request: api.reviewBookmark.mock.calls,
        refresh: api.refresh.mock.calls.length,
        before,
        hidden,
        error: document.querySelector('[role=alert]')?.textContent ?? null,
      });
    } catch (error) {
      observe('カード', String(error));
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  },
  check: (_, trace, expected) => differs('カード', '見直し', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '再改訂の比較元に初回の保存版を使う',
      history: { enumerated: '再改訂・成功' },
      law: '見直し',
      corrupt: (t) =>
        t.map((o) => ({
          ...o,
          value: {
            ...(o.value as object),
            link: ['/notes/estimate/revisions/5?from=1', '1 から 5 への変更を見る'],
          },
        })),
    },
  ],
});
