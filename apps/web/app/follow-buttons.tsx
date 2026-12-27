'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Fragment, useId, useState } from 'react';
import { CheckIcon, EyeOffIcon, PlusIcon } from '../components/ui/icons';
import { Toggle } from '../components/ui/toggle';
import { useApiErrorText } from '../lib/api-error-message';
import {
  type FollowChoice,
  type FollowFailure,
  type FollowTarget,
  followFailure,
} from '../lib/follows';
import { homeListPath } from '../lib/home-lists';
import { sendFollow } from '../lib/send-follow';
import { FollowAlert } from './follow-alert';
import { textLink } from './styles';

/** 押したボタンの下に出す結果 */
type Feedback =
  | { kind: 'none' }
  | { kind: 'done'; choice: FollowChoice; on: boolean; switched: boolean }
  | { kind: 'failed'; failure: FollowFailure };

/** まだしていない方のボタンに添える絵 */
const icons = { follow: <PlusIcon />, mute: <EyeOffIcon /> };

/**
 * タグのページと人のページの「フォロー」と「ミュート」のボタン。押すたびにする・やめるを切り替え、API が返した状態を出す
 * （押したままの方がいまの状態）。どちらか一方だけで、もう一方を押すと入れ替わる。
 * どちらも本人だけのもので、だれにも（相手の人にも）知らせない。フォローしたタグと人のノートはトップの「フォロー中」に並ぶので、結果にその入口を添える。
 * 送り終えたら画面を読み直し、戻ったトップの「フォロー中」にも変えたフォローを出す（公開範囲の切り替えと同じ）
 */
export function FollowButtons({
  target,
  initial,
  releaseOnly = false,
}: {
  target: FollowTarget;
  initial: FollowChoice | null;
  /** やめることだけができる相手（無効になった人）か。initial の方のボタンだけを出す */
  releaseOnly?: boolean;
}) {
  const t = useTranslations('Follow');
  const errorText = useApiErrorText();
  const router = useRouter();
  const [chosen, setChosen] = useState(initial);
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>({ kind: 'none' });
  const descriptionId = useId();

  const switchingTo = releaseOnly || !chosen ? null : chosen === 'follow' ? 'mute' : 'follow';

  const toggle = async (choice: FollowChoice) => {
    if (sending) return;
    const want = chosen !== choice;
    setSending(true);
    setFeedback({ kind: 'none' });
    try {
      const on = await sendFollow(target, choice, want);
      setChosen(on ? choice : null);
      setFeedback({ kind: 'done', choice, on, switched: choice === switchingTo });
      router.refresh();
    } catch (error) {
      setFeedback({ kind: 'failed', failure: followFailure(error, choice, want, t, errorText) });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 max-sm:w-full">
      {/* 押した状態は、押したときではなく API が返したときに変える */}
      {(['follow', 'mute'] as const)
        .filter((choice) => !releaseOnly || choice === initial)
        .map((choice) => (
          <Fragment key={choice}>
            <Toggle
              tone="accent"
              size="small"
              pressed={chosen === choice}
              onPressedChange={() => toggle(choice)}
              disabled={sending}
              aria-describedby={
                switchingTo === choice
                  ? `${descriptionId}-${choice} ${descriptionId}`
                  : `${descriptionId}-${choice}`
              }
            >
              {chosen === choice ? <CheckIcon /> : icons[choice]}
              {t(choice)}
            </Toggle>
            <span id={`${descriptionId}-${choice}`} className="sr-only">
              {t(`guide.${choice}.${target.kind}`)}
            </span>
          </Fragment>
        ))}
      {/* w-0 は、人のページの名前の隣で、長い知らせが欄を広げてボタンごと次の行に落とすのを防ぐ */}
      <span role="status" className="relative w-0 basis-full text-meta text-muted empty:absolute">
        {feedback.kind === 'done' &&
          feedback.on &&
          feedback.choice === 'follow' &&
          t.rich('followed', {
            switched: String(feedback.switched),
            a: (text) => (
              <Link href={homeListPath('following')} className={`${textLink} whitespace-nowrap`}>
                {text}
              </Link>
            ),
          })}
        {feedback.kind === 'done' &&
          feedback.on &&
          feedback.choice === 'mute' &&
          t('muted', { kind: target.kind, switched: String(feedback.switched) })}
        {feedback.kind === 'done' &&
          !feedback.on &&
          (feedback.choice === 'follow'
            ? t('unfollowed')
            : t(releaseOnly ? 'unmuted' : 'resumeFollow'))}
      </span>
      {switchingTo && (
        <span id={descriptionId} className="w-0 basis-full text-meta text-muted">
          {t(switchingTo === 'mute' ? 'beforeMute' : 'beforeFollow')}
        </span>
      )}
      {feedback.kind === 'failed' && <FollowAlert failure={feedback.failure} />}
    </div>
  );
}
