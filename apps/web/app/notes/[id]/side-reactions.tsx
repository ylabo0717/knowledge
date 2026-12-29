'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '../../../components/ui/button';
import { CheckIcon, LinkIcon } from '../../../components/ui/icons';
import { BookmarkButton } from '../../bookmark-button';
import { sideAlert } from '../../styles';
import { CommentJump } from './comment-count';
import { useCopyLink } from './comment-link';
import { LikeButton } from './like-button';

/**
 * どこを読んでいても押せる、ノートの操作。LikeScope の中に置く。
 * 広い画面（lg 以上）では本文の枠の左の外に縦に並べ、読み進めても上に残す。
 * 左に場所のない狭い画面では、画面の左下に横に並べて浮かべる（右下は「目次」）。文字を入力している間は出さず、入力欄やキーボードの上を隠さない。
 * できなかったわけは近くに重なって浮かぶので、後に押したほうの 1 つだけを出す
 */
export function SideReactions({
  id,
  target,
  bookmarked,
}: {
  id: string;
  target: { title: string; number: number };
  bookmarked: boolean;
}) {
  const t = useTranslations('Like');
  const feedback = useTranslations('HeadingLinks');
  const { result, copy } = useCopyLink(`/notes/${encodeURIComponent(id)}`);
  const [last, setLast] = useState<'like' | 'bookmark' | 'copy'>();
  const copied = last === 'copy' && result?.copied;
  return (
    <aside
      aria-label={t('reactions')}
      data-side-reactions
      className="z-10 max-lg:fixed max-lg:bottom-4 max-sm:left-[8px] sm:max-lg:left-4 max-lg:mb-(--corner-height) max-lg:typing:hidden lg:absolute lg:top-0 lg:right-full lg:mr-4 lg:h-full"
    >
      <div className="flex items-start max-sm:gap-[4px] max-sm:p-[6px] max-sm:[&_button]:size-[44px] max-sm:[&_svg]:max-w-[80%] max-sm:[&_svg]:max-h-[80%] max-lg:rounded-card sm:gap-3 lg:items-center max-lg:border max-lg:border-border max-lg:bg-bg sm:max-lg:p-1.5 max-lg:shadow-md lg:sticky lg:top-20 lg:flex-col">
        {/* できなかったわけを浮かべる基準は、広い画面では各ボタン、狭い画面では並び全体（右へはみ出さない）。いいねできない人には中身がないので、間も空けない */}
        <div className="flex flex-col items-center gap-1 wrap-anywhere max-sm:max-w-[64px] empty:hidden lg:relative">
          <LikeButton place="side" muted={last !== 'like'} onPress={() => setLast('like')} />
        </div>
        <CommentJump onJump={() => setLast(undefined)} />
        <div className="lg:relative">
          <BookmarkButton
            id={id}
            target={target}
            initial={bookmarked}
            place="note-side"
            muted={last !== 'bookmark'}
            onPress={() => setLast('bookmark')}
          />
        </div>
        <div className="lg:relative">
          <Button
            size="icon-large"
            title={t('copyLink')}
            onClick={() => {
              setLast('copy');
              return copy();
            }}
          >
            {copied ? <CheckIcon /> : <LinkIcon />}
            <span className="sr-only">{t('copyLink')}</span>
          </Button>
          <span role="status" className="sr-only">
            {copied && feedback('copied')}
          </span>
          {last === 'copy' && result?.copied === false && (
            <p role="alert" className={sideAlert}>
              {feedback('failed')}{' '}
              <span className="block select-all wrap-anywhere">{result.url}</span>
            </p>
          )}
        </div>
      </div>
    </aside>
  );
}
