'use client';

import { useTranslations } from 'next-intl';
import { createContext, type ReactNode, use, useId, useState } from 'react';
import { HeartIcon } from '../../../components/ui/icons';
import { Toggle } from '../../../components/ui/toggle';
import { browserApi, type LikeState, type NoteComment } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { type LikeHint, likeHint } from '../../../lib/note-display';
import { useReopened, useServerValue } from '../../../lib/server-value';
import { FailureMessage } from '../../failure-message';
import { sideAlert } from '../../styles';

/** ボタンを置く所。side は本文の横（狭い画面では画面の左下）でアイコンと数だけ、bottom は本文の下で名前と案内も見せる */
type Place = 'side' | 'bottom';

/**
 * いいねの状態と、押すたびに付ける・取り消すを切り替える操作。send は、付ける（true）か取り消す（false）かを送り、いまの数と状態を返す。
 * 押した状態は、押したときではなく send が返したときに変える。error は、うまくいかなかったわけ
 */
function useLikes(initial: LikeState, send: (liked: boolean) => Promise<LikeState>) {
  const t = useTranslations('Like');
  const errorMessage = useApiErrorMessage();
  const [likes, setLikes] = useServerValue(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useReopened(() => setError(null));

  const toggle = async () => {
    setPending(true);
    setError(null);
    try {
      setLikes(await send(!likes.liked));
    } catch (e) {
      setError(errorMessage(e, t(likes.liked ? 'removeFailed' : 'failed')));
    } finally {
      setPending(false);
    }
  };
  return { likes, pending, error, toggle };
}

const LikeContext = createContext<{
  likes: LikeState;
  canLike: boolean;
  hint: LikeHint | null;
  pending: boolean;
  /** うまくいかなかったわけ。押したボタンのそばにだけ出す */
  error: { place: Place; message: string } | null;
  toggle: (place: Place) => void;
} | null>(null);

/** 読む画面のいいねの状態。中に置いたボタン（LikeButton）は、どれを押しても同じ状態と数にそろい、送っている間はどれからも送らない */
export function LikeScope({
  id,
  initial,
  canLike,
  hint,
  children,
}: {
  id: string;
  initial: LikeState;
  canLike: boolean;
  /** だれに届くかの案内（likeHint）。null なら出さない */
  hint: LikeHint | null;
  children: ReactNode;
}) {
  const { error, toggle, ...state } = useLikes(initial, (liked) =>
    liked ? browserApi.notes.like({ id }) : browserApi.notes.unlike({ id }),
  );
  const [pressed, setPressed] = useState<Place>('bottom');
  return (
    <LikeContext
      value={{
        ...state,
        canLike,
        hint,
        error: error === null ? null : { place: pressed, message: error },
        toggle: (place) => {
          setPressed(place);
          void toggle();
        },
      }}
    >
      {children}
    </LikeContext>
  );
}

/**
 * 読む画面のいいね。LikeScope の中に置く。押すたびに付ける・取り消すを切り替え、API が返した数と状態を出す。
 * 自分用のブックマークと取り違えないよう、本文の下では書いた人に届くことをボタンの隣に短く書く。だれが押したかは伝えないことなどの全文は、読み上げとポインターを重ねたときに出す。
 * 持ち主も自分のノートに付けられる（案内は読む人向けなので書かない）。付けられない人（管理者として他人の非公開ノートを読む人）には、本文の下に数だけを出す。
 * 本文の下の置く先は折り返す横並び（flex-wrap）で、うまくいかなかったわけは 1 行を使う。本文の横では、ボタンの隣に浮かべる
 */
export function LikeButton({
  place,
  muted = false,
  onPress,
}: {
  place: Place;
  /** うまくいかなかったわけを出さない（隣の別のボタンが後に押された） */
  muted?: boolean;
  /** このボタンを押した */
  onPress?: () => void;
}) {
  const t = useTranslations('Like');
  const descriptionId = useId();
  const scope = use(LikeContext);
  // biome-ignore lint/plugin: 開発者に向けた文で、画面には出ない
  if (scope === null) throw new Error('LikeButton は LikeScope の中に置く');
  const { likes, canLike, hint, pending, error, toggle } = scope;
  const side = place === 'side';

  if (!canLike) {
    return !side && likes.count > 0 ? (
      <p className="m-0 self-center">{t('count', { count: likes.count })}</p>
    ) : null;
  }

  return (
    <>
      <Toggle
        size={side ? 'icon-large' : 'default'}
        pressed={likes.liked}
        onPressedChange={() => {
          onPress?.();
          toggle(place);
        }}
        disabled={pending}
        title={hint?.full}
        aria-describedby={hint === null ? undefined : descriptionId}
        data-agent-confirm={t('agent')}
      >
        <HeartIcon className={likes.liked ? 'fill-current' : undefined} />
        <span className={side ? 'sr-only' : undefined}>
          {t('like')} <span className="tabular-nums">{likes.count}</span>
        </span>
      </Toggle>
      {side && (
        <span aria-hidden="true" className="min-w-4 text-center text-meta text-muted tabular-nums">
          {likes.count}
        </span>
      )}
      {hint !== null && (
        <>
          {!side && (
            <span aria-hidden="true" className="text-meta text-muted">
              {hint.short}
            </span>
          )}
          <span id={descriptionId} className="sr-only">
            {hint.full}
          </span>
        </>
      )}
      {error?.place === place && !muted && (
        <p className={side ? sideAlert : 'm-0 basis-full text-danger'} role="alert">
          <FailureMessage>{error.message}</FailureMessage>
        </p>
      )}
    </>
  );
}

/** コメントのいいねの状態と操作。編集の欄を開いてボタンを隠しても忘れないよう、ボタンではなくコメントが持つ */
export const useCommentLikes = ({ id, likes }: NoteComment) =>
  useLikes(likes, (liked) =>
    liked ? browserApi.comments.like({ id }) : browserApi.comments.unlike({ id }),
  );

/**
 * コメントのいいね。アイコンと数だけのボタンで、「返信」などと並べる。だれに届くかは、読み上げとポインターを重ねたときに出す（自分のコメントなら出さない）。
 * うまくいかなかったわけ（state.error）は、置く側がボタンの並びの下に出す
 */
export function CommentLikeButton({
  target,
  comment: { author, permissions },
  state: { likes, pending, toggle },
}: {
  comment: NoteComment;
  target: string;
  state: ReturnType<typeof useCommentLikes>;
}) {
  const t = useTranslations('Like');
  const tHints = useTranslations('ReachHints');
  return (
    <Toggle
      size="small"
      pressed={likes.liked}
      onPressedChange={toggle}
      disabled={pending}
      title={likeHint(author, permissions.edit, tHints)?.full}
      aria-label={t('commentLike', { target, count: likes.count })}
      data-agent-confirm={t('agentComment')}
    >
      <HeartIcon className={likes.liked ? 'fill-current' : undefined} />
      <span>
        <span className="sr-only">{t('like')} </span>
        <span className="tabular-nums">{likes.count}</span>
      </span>
    </Toggle>
  );
}
