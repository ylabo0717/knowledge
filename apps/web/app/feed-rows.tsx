'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';
import { Button } from '../components/ui/button';
import { LayersIcon, ListIcon } from '../components/ui/icons';
import type { FeedItem } from '../lib/api';
import {
  FEED_VIEW_COOKIE,
  type FeedRow,
  type FeedView,
  feedRowLabel,
  feedRows,
  feedViewCookie,
  parseFeedView,
} from '../lib/feed-rows';
import { feedKindLabel } from '../lib/note-display';
import { revisionPagePath } from '../lib/revision-display';
import { useNoteWords } from '../lib/use-note-words';
import { FeedCheckLine, useFeedChecked } from './feed-check';
import { HomeNoteItem } from './home-note-item';
import { aiBadge, badge, hint, newBadge, noteMeta } from './styles';

/**
 * 選んだ並べ方を Cookie で覚える。選び直したら同じ画面の切り替えと一覧の両方をすぐ組み直す。
 * 画面の中で戻ったときは、サーバーが前に描いた古い値ではなく、いまの Cookie の値で出す
 */
const listeners = new Set<() => void>();
const viewStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  read(): FeedView {
    const prefix = `${FEED_VIEW_COOKIE}=`;
    return parseFeedView(
      document.cookie
        .split('; ')
        .find((item) => item.startsWith(prefix))
        ?.slice(prefix.length),
    );
  },
  write(view: FeedView) {
    // biome-ignore lint/suspicious/noDocumentCookie: 同期で書いてすぐ組み直すため。非同期の Cookie Store API では、書き終わる前に組み直す
    document.cookie = feedViewCookie(view, location.protocol === 'https:');
    for (const listener of listeners) listener();
  },
};

/** 選んだ並べ方。initial はサーバーが描いたときの Cookie の値で、読み込み直後（hydration）はこれを使う */
function useFeedView(initial: FeedView): FeedView {
  return useSyncExternalStore(viewStore.subscribe, viewStore.read, () => initial);
}

/**
 * 並べ方の切り替え（一覧の上）。同じノートが 2 回以上並ぶページにだけ出す。押すと取り直さずに同じページを組み直し、端末の Cookie に残す
 */
export function FeedViewSwitch({ initial }: { initial: FeedView }) {
  const t = useTranslations('FeedRows');
  const view = useFeedView(initial);
  return (
    <div className={`mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 ${hint}`}>
      <p role="status" className="m-0">
        {view === 'grouped' ? t('grouped') : t('timeline')}
      </p>
      <Button
        size="small"
        onClick={() => viewStore.write(view === 'grouped' ? 'timeline' : 'grouped')}
      >
        {view === 'grouped' ? <ListIcon /> : <LayersIcon />}
        {view === 'grouped' ? t('showTimeline') : t('showGrouped')}
      </Button>
    </div>
  );
}

/**
 * フィードの 1 ページのカード（lib/feed-rows.ts の行）。同じノートが 2 回以上並ぶ行（まとめた行と、線で分けた行）は、いちばん新しく届いた掲載のカードに、
 * 掲載ごとの日時・種類・版・AI の印の開閉を添える。
 * 前回の確認位置の線は行の先頭の項目の上に引く（線をまたいでまとめないので、線の位置の項目はいつも行の先頭）。
 * bookmarked はブックマークしているノートの ID（取れなければ null でボタンを出さない）、readable は lib/feed-rows.ts の readableFeedRevisions、
 * viewerId は見ている人（取れなければ null でミュートのボタンを出さない）
 */
export function FeedRows({
  items,
  initialView,
  bookmarked,
  readable,
  viewerId,
}: {
  items: readonly FeedItem[];
  initialView: FeedView;
  bookmarked: readonly string[] | null;
  readable: Readonly<Record<string, Readonly<Record<number, string>>>>;
  viewerId: string | null;
}) {
  const view = useFeedView(initialView);
  const checked = useFeedChecked();
  return feedRows(items, checked, view).map((row) => {
    const [head] = row.items;
    return (
      <HomeNoteItem
        key={head.seq}
        note={head.note}
        feed={head}
        listedTitle={readable[head.note.id]?.[head.revision]}
        bookmarked={bookmarked?.includes(head.note.id)}
        mark={<FeedCheckLine seq={head.seq} />}
        viewerId={viewerId}
      >
        {row.history && <FeedHistory row={row} readable={readable[head.note.id] ?? {}} />}
      </HomeNoteItem>
    );
  });
}

/**
 * 掲載の開閉。開くと掲載ごとに、届いた新しい順に日時・種類・版・AI の印（どの掲載もノートのいまのもの）を並べる。題（カード）はいまの版を開き、
 * 版の番号は読める版だけ、その掲載のときの版の画面（前の版からの変更）へのリンクにする。書き出しはカードの先頭の掲載の版が
 * いまの版のときだけで（API が前の版の項目には添えない）、前の掲載の本文はここに出さない
 */
function FeedHistory({
  row,
  readable,
}: {
  row: FeedRow<FeedItem>;
  readable: Readonly<Record<number, string>>;
}) {
  const t = useTranslations('FeedRows');
  const tItem = useTranslations('NoteItem');
  const { aiLabel, formatDateTime, displayTitle } = useNoteWords();
  const [head] = row.items;
  return (
    <details className="mt-1 text-meta">
      <summary className="w-fit cursor-pointer text-muted">{feedRowLabel(row, t)}</summary>
      <p className={`m-0 mt-1 ${hint}`}>
        {t('historyGuide', { publishedRevision: head.publishedRevision })}
      </p>
      <ol aria-label={t('history')} className="m-0 mt-1 grid list-none gap-1 p-0">
        {row.items.map((item) => {
          const title = readable[item.revision];
          const ai = aiLabel(item.note);
          return (
            <li key={item.seq} className={noteMeta}>
              <time dateTime={item.at}>{formatDateTime(item.at)}</time>
              <span className={item.kind === 'new' ? newBadge : badge}>
                {feedKindLabel(item, tItem)}
              </span>
              {item.revision === item.publishedRevision || readable[item.revision] !== undefined ? (
                <Link href={revisionPagePath(item.note.id, item.revision, 'diff')}>
                  {tItem('revision', { revision: item.revision })}
                </Link>
              ) : (
                <span>{tItem('revision', { revision: item.revision })}</span>
              )}
              {title !== undefined && title !== item.note.title && (
                <span className="wrap-anywhere">
                  {tItem('listedTitle', { title: displayTitle(title) })}
                </span>
              )}
              {ai && (
                <span className={aiBadge} title={ai}>
                  AI
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </details>
  );
}
