'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { LinkIcon } from '../../../components/ui/icons';
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from '../../../components/ui/popover';
import { BookmarkButton } from '../../bookmark-button';
import { CommentJump } from './comment-count';
import { LikeButton } from './like-button';
import { NoteLinks } from './note-links';

/**
 * どこを読んでいても押せる、ノートの操作。LikeScope の中に置く。
 * 広い画面（lg 以上）では本文の枠の左の外に縦に並べ、読み進めても上に残す。
 * 左に場所のない狭い画面では、画面の左下に横に並べて浮かべる（右下は「目次」）。文字を入力している間は出さず、入力欄やキーボードの上を隠さない。
 * できなかったわけは近くに重なって浮かぶので、後に押したほうの 1 つだけを出す
 */
export function SideReactions({
  bookId,
  id,
  revision,
  target,
  bookmarked,
}: {
  id: string;
  bookId?: string | undefined;
  revision: number;
  target: { title: string; number: number };
  bookmarked: boolean;
}) {
  const t = useTranslations('Like');
  const [last, setLast] = useState<'like' | 'bookmark'>();
  return (
    <aside
      aria-label={t('reactions')}
      data-side-reactions
      className="z-10 max-lg:fixed max-lg:bottom-4 max-sm:left-[8px] sm:max-lg:left-4 max-lg:mb-(--corner-height) max-lg:typing:hidden lg:absolute lg:top-0 lg:right-full lg:mr-4 lg:h-full"
    >
      {/* 狭い画面で正方形にそろえるのはアイコンだけ。開いた面のリンクの選択肢は文字を折り返す。 */}
      <div className="flex items-start max-sm:gap-[4px] max-sm:p-[6px] max-sm:[&_button:has(svg)]:size-[44px] max-sm:[&_svg]:max-w-[80%] max-sm:[&_svg]:max-h-[80%] max-lg:rounded-card sm:gap-3 lg:items-center max-lg:border max-lg:border-border max-lg:bg-bg sm:max-lg:p-1.5 max-lg:shadow-md lg:sticky lg:top-20 lg:flex-col">
        {/* できなかったわけを浮かべる基準は、広い画面では各ボタン、狭い画面では並び全体（右へはみ出さない）。いいねできない人には中身がないので、間も空けない */}
        <div className="flex flex-col items-center gap-1 wrap-anywhere max-sm:max-w-[64px] empty:hidden lg:relative">
          <LikeButton place="side" muted={last !== 'like'} onPress={() => setLast('like')} />
        </div>
        <CommentJump onJump={() => setLast(undefined)} />
        <div className="lg:relative">
          <BookmarkButton
            bookId={bookId}
            id={id}
            target={target}
            initial={bookmarked}
            place="note-side"
            muted={last !== 'bookmark'}
            onPress={() => setLast('bookmark')}
          />
        </div>
        <Popover>
          <PopoverTrigger
            size="icon-large"
            title={t('copyLink')}
            onClick={() => setLast(undefined)}
          >
            <LinkIcon />
            <span className="sr-only">{t('copyLink')}</span>
          </PopoverTrigger>
          <PopoverContent sideOffset={6}>
            <PopoverTitle>{t('copyLink')}</PopoverTitle>
            <PopoverDescription>{t('copyGuide')}</PopoverDescription>
            <NoteLinks key={revision} id={id} revision={revision} />
          </PopoverContent>
        </Popover>
      </div>
    </aside>
  );
}
