'use client';

import { useTranslations } from 'next-intl';
import { BookOpenIcon, XIcon } from '../../../components/ui/icons';
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTitle,
} from '../../../components/ui/popover';
import type { LinkPreview } from '../../../lib/api';

import { useNoteWords } from '../../../lib/use-note-words';
import { actions, aiBadge, badge, linkButton, noteMeta, outdatedBadge } from '../../styles';
import { UserAvatar } from '../../user-avatar';

/** 下見を開いたリンク */
export interface PreviewTarget {
  /** 押した「概要」のボタン。下見はこのそばに出し、閉じたらここへフォーカスを戻す */
  trigger: HTMLElement;
  /** 本文に書いたリンクの行き先。「開く」は本文のリンクと同じ所へ移る */
  href: string;
  preview: LinkPreview;
}

/**
 * 本文の内部リンクの下見。「概要」のボタンのそばに、リンク先の公開中の版の題・書いた人・日時と書き出しを出す。
 * ページは暗くせず、そのまま送れる。フォーカスは中に留め、Esc・「閉じる」・外を押すと閉じて、押した「概要」へ戻す。
 * 「開く」は本文のリンクと同じく、ページを読み込んで移る（下見を出すだけでは、リンク先を先読みしない）
 */
export function LinkPreviewPopover({
  target,
  open,
  onOpenChange,
}: {
  target: PreviewTarget | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange} modal="trap-focus">
      {target && (
        <PopoverContent
          anchor={target.trigger}
          side="bottom"
          align="start"
          finalFocus={() => target.trigger}
        >
          <Preview target={target} />
        </PopoverContent>
      )}
    </Popover>
  );
}

function Preview({ target: { href, preview } }: { target: PreviewTarget }) {
  const t = useTranslations('LinkPreview');
  const { t: note, aiLabel, displayTitle, authorName, formatDateTime } = useNoteWords();
  const ai = aiLabel(preview);
  return (
    <>
      <PopoverTitle>{displayTitle(preview.title)}</PopoverTitle>
      <div className={noteMeta}>
        <span className="inline-flex items-center gap-1.5">
          <UserAvatar user={preview.author} />
          {authorName(preview.author)}
        </span>
        <time dateTime={preview.updatedAt}>{formatDateTime(preview.updatedAt)}</time>
        {preview.visibility !== 'public' && (
          <span className={badge}>{note(preview.visibility)}</span>
        )}
        {preview.status === 'outdated' && <span className={outdatedBadge}>{note('outdated')}</span>}
        {ai && (
          <span className={aiBadge} title={ai}>
            AI
          </span>
        )}
      </div>
      {/* 書き出しは公開中の版の本文から公開したときに作ったもの。作る前に公開したままのノートにはない */}
      {preview.excerpt && <p className="m-0 wrap-anywhere">{preview.excerpt}</p>}
      <div className={`${actions} mt-1`}>
        <a href={href} className={linkButton('primary')}>
          <BookOpenIcon />
          {t('open')}
        </a>
        <PopoverClose>
          <XIcon />
          {t('close')}
        </PopoverClose>
      </div>
    </>
  );
}
