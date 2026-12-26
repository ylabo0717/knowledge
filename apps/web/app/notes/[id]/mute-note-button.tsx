'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { CheckIcon, EyeOffIcon } from '../../../components/ui/icons';
import { useNoteMute } from '../../../lib/use-note-mute';
import { FollowAlert } from '../../follow-alert';
import { actionButton } from '../../styles';

/**
 * 読む画面の題の下に、履歴や Markdown と並べる「ミュート」。押すたびにする・解除するを切り替え、API が返した状態を出す。
 * 並びのリンクと同じ見た目の文字のボタンにし、結果は並びの下に 1 行使って出す。
 * 送り終えたら画面を読み直し、戻ったトップと設定の一覧にも変えたミュートを出す
 */
export function MuteNoteButton({ id, initial }: { id: string; initial: boolean }) {
  const t = useTranslations('Follow');
  const router = useRouter();
  const { muted, failure, send } = useNoteMute(id, initial);
  const [changed, setChanged] = useState(false);

  const toggle = async () => {
    setChanged(false);
    if (!(await send(!muted))) return;
    setChanged(true);
    router.refresh();
  };

  return (
    <>
      {/* disabled にするとフォーカスが外れる。送っている間に押しても、もう一度は送らない（lib/note-mutes.ts） */}
      <button
        type="button"
        aria-pressed={muted}
        title={t('guide.mute.note')}
        onClick={toggle}
        className={actionButton}
      >
        {muted ? <CheckIcon /> : <EyeOffIcon />}
        {t(muted ? 'muting' : 'mute')}
      </button>
      <span
        role="status"
        className="relative order-last basis-full text-meta text-muted empty:absolute"
      >
        {changed && t(muted ? 'mutedNote' : 'unmuted')}
      </span>
      {failure !== null && (
        <div className="order-last basis-full">
          <FollowAlert failure={failure} />
        </div>
      )}
    </>
  );
}
