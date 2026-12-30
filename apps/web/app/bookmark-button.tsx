'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useId, useState, useSyncExternalStore } from 'react';
import type { ButtonSize } from '../components/ui/button';
import { BookmarkIcon } from '../components/ui/icons';
import { Toggle } from '../components/ui/toggle';
import { browserApi } from '../lib/api';
import { useApiErrorText } from '../lib/api-error-message';
import {
  type BookmarkFeedback,
  bookmarkFailure,
  bookmarkStates,
  isStaleFeedback,
} from '../lib/bookmark-states';
import { loginPath } from '../lib/next-path';
import { useSharedToggle } from '../lib/use-shared-toggle';
import { sideAlert, textLink } from './styles';

export function BookmarkTotal({ ids }: { ids: readonly string[] }) {
  const t = useTranslations('Bookmark');
  const count = useSyncExternalStore(
    bookmarkStates.subscribe,
    () => ids.filter((id) => bookmarkStates.get(id)?.on !== false).length,
    () => ids.length,
  );
  return t(count === ids.length ? 'total' : 'remaining', { count });
}

const inlineMessage = 'relative basis-full text-meta';

/**
 * 置く場所ごとの見た目。カードはアイコンだけの丸いボタンにし（右の端に寄せるのはカード）、読む画面の本文の下は名前も見せて左にそろえる。
 * 本文の横（note-side）はいつも見えているので、アイコンだけにし、保存した結果は塗りつぶしと読み上げで伝え、
 * できなかったわけだけをボタンの隣に浮かべる（本文に文を重ね続けない）
 */
const places = {
  card: {
    size: 'icon',
    status: `${inlineMessage} text-right text-muted`,
    alert: `m-0 ${inlineMessage} text-right text-danger`,
    described: false,
  },
  'note-side': {
    size: 'icon-large',
    status: 'sr-only',
    alert: sideAlert,
    described: false,
  },
  // 本文の下は、書いた人に届くいいねと並ぶので、自分用であることをボタンの隣に短く書く
  'note-bottom': {
    size: 'default',
    status: `${inlineMessage} order-last text-muted`,
    alert: `m-0 ${inlineMessage} order-last text-danger`,
    described: true,
  },
} satisfies Record<
  string,
  {
    size: ButtonSize;
    status: string;
    alert: string;
    described: boolean;
  }
>;

/**
 * ブックマークのボタン。一覧のカード（検索、トップのすべての更新とフィード、ブックマークの一覧）と読む画面の本文の横と下に置き、
 * どの入口で押しても同じノートのボタンは同じ状態にそろう（lib/bookmark-states.ts）。押すたびにする・外すを切り替え、API が返した状態を出す。
 * 本人だけのもので、いいねと違って書いた人には知らせず、数もだれにも見せない。
 * 結果は押したボタンの下に出す（保存したら「ブックマークしました」と一覧への入口（一覧の画面では入口を出さない）、できなければわけと直し方）。
 * 本文の横のほかは、置く先は折り返す横並び（flex-wrap）で、結果は 1 行を使う。本文の下では、自分用であることをボタンの隣に短く出し、全文は読み上げとポインターを重ねたときに出す。カードの上では、カード全体に広げた題のリンクより上に置いて押せるようにする
 */
export function BookmarkButton({
  bookId,
  id,
  target,
  initial,
  place,
  muted = false,
  onPress,
}: {
  id: string;
  bookId?: string | undefined;
  target: { title: string; number: number };
  /** 画面を描いたときの状態。この画面でまだ押していなければこれを出す */
  initial: boolean;
  place: keyof typeof places;
  /** できなかったわけを出さない（隣の別のボタンが後に押された） */
  muted?: boolean;
  /** このボタンを押した */
  onPress?: () => void;
}) {
  const t = useTranslations('Bookmark');
  const errorText = useApiErrorText();
  const onList = usePathname() === '/bookmarks';
  const state = useSharedToggle(bookmarkStates, id);
  const bookmarked = state?.on ?? initial;
  const [feedback, setFeedback] = useState<BookmarkFeedback>({ kind: 'none' });
  // 同じノートのほかのボタンで状態を変えたら、この下の文は古いので消す（描く途中で直す React の書き方）
  if (isStaleFeedback(feedback, bookmarked)) setFeedback({ kind: 'none' });
  const { size, status, alert, described } = places[place];
  const descriptionId = useId();

  const toggle = async () => {
    onPress?.();
    setFeedback({ kind: 'none' });
    try {
      const result = await bookmarkStates.send(id, !bookmarked, async (want) => {
        const { notes } = browserApi;
        return (await (want ? notes.bookmark({ id, bookId }) : notes.unbookmark({ id })))
          .bookmarked;
      });
      // null は、同じノートをほかのボタンから送っている途中だったとき（送らなかった）
      if (result !== null)
        setFeedback(
          result ? { kind: 'saved', bookmarked: true } : { kind: 'removed', bookmarked: false },
        );
    } catch (error) {
      const { message, relogin } = bookmarkFailure(error, !bookmarked, t, errorText);
      setFeedback({
        kind: 'failed',
        message,
        login: relogin ? loginPath(`${window.location.pathname}${window.location.search}`) : null,
        bookmarked,
      });
    }
  };

  return (
    <>
      <span className="relative">
        {/* 押した状態は、押したときではなく API が返したときに変える */}
        <Toggle
          tone="accent"
          size={size}
          aria-label={t('bookmarkOf', target)}
          pressed={bookmarked}
          onPressedChange={toggle}
          disabled={state?.sending ?? false}
          title={t('full')}
          aria-describedby={described ? descriptionId : undefined}
        >
          <BookmarkIcon className={bookmarked ? 'fill-current' : undefined} />
          <span className={size === 'default' ? undefined : 'sr-only'}>{t('bookmark')}</span>
        </Toggle>
      </span>
      {described && (
        <>
          <span aria-hidden="true" className="text-meta text-muted">
            {t('short')}
          </span>
          <span id={descriptionId} className="sr-only">
            {t('full')}
          </span>
        </>
      )}
      {/* 読み上げの領域は初めから置いておく。空の間は場所を取らない（行を作らない）よう、流れの外に出す */}
      <span role="status" className={`${status} empty:absolute`}>
        {feedback.kind === 'saved' &&
          t.rich('saved', {
            // 読み上げだけの文には見えないリンクを、一覧の画面にはいまの画面へのリンクを置かない
            a: (text) =>
              place === 'note-side' || onList ? null : (
                <Link href="/bookmarks" className={`${textLink} whitespace-nowrap`}>
                  {text}
                </Link>
              ),
          })}
        {feedback.kind === 'removed' && t('removed')}
      </span>
      {feedback.kind === 'failed' && !muted && (
        <p role="alert" className={alert}>
          {feedback.message}
          {feedback.login !== null && (
            <>
              {' '}
              <Link href={feedback.login} className={`${textLink} whitespace-nowrap`}>
                {t('logIn')}
              </Link>
            </>
          )}
        </p>
      )}
    </>
  );
}
