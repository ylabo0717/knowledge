'use client';

import { useTranslations } from 'next-intl';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { Button } from '../components/ui/button';
import { EyeOffIcon } from '../components/ui/icons';
import type { FollowFailure } from '../lib/follows';
import { useNoteMute } from '../lib/use-note-mute';
import { FollowAlert } from './follow-alert';

/** MutableNote が、中に置いた MuteCardButton に渡すもの */
interface CardMute {
  title: string;
  sending: boolean;
  failure: FollowFailure | null;
  onMute: () => void;
}
const CardMuteContext = createContext<CardMute | null>(null);

/**
 * トップのカードの中身（children）。ミュートすると、同じ場所で「…をミュートしました」と「元に戻す」の 1 行に替える。
 * 画面は読み直さない（読み直すとカードごと消え、元に戻せなくなる）。状態は同じノートで共有するので（lib/note-mutes.ts）、
 * フィードに同じノートが何度も並んでいればすべて替わり、読む画面でミュートしてから戻ったときも替わっている。title はノートの題
 */
export function MutableNote({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  const t = useTranslations('Follow');
  const { muted, sending, failure, send } = useNoteMute(id);
  const [undone, setUndone] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const statusId = useId();
  // 押したボタンは替わるときに消えるので、押したカードだけ、替わりに出たものへフォーカスを移す
  const pressed = useRef(false);
  useEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    // 待っている間にほかの所へ移ったフォーカスは動かさない
    if (document.activeElement !== document.body) return;
    frame.current?.querySelector<HTMLElement>(muted ? 'button' : 'a')?.focus();
  }, [muted]);

  const change = async (want: boolean) => {
    pressed.current = true;
    if (await send(want)) setUndone(!want);
    else pressed.current = false;
  };

  return (
    <div
      ref={frame}
      // カードの上下の余白を詰めて、低い 1 行にする
      className={muted ? '-my-2 flex flex-wrap items-center gap-x-3 gap-y-1' : undefined}
    >
      {/* 読み上げの領域は初めから置いておく */}
      <p
        id={statusId}
        role="status"
        className={muted ? 'm-0 min-w-0 flex-1 text-meta text-muted' : 'sr-only'}
      >
        {muted
          ? t.rich('noteMuted', {
              title,
              // 長い題は 1 行で切る。かぎかっこと後の文は残す
              name: (text) => (
                <span className="inline-block max-w-[calc(100%-2em)] truncate align-bottom text-fg sm:max-w-3/5">
                  {text}
                </span>
              ),
            })
          : undone && t('unmuted')}
      </p>
      {muted ? (
        <>
          <Button
            size="small"
            disabled={sending}
            aria-describedby={statusId}
            onClick={() => change(false)}
          >
            {t('undoMute')}
          </Button>
          {failure !== null && <FollowAlert failure={failure} />}
        </>
      ) : (
        <CardMuteContext value={{ title, sending, failure, onMute: () => change(true) }}>
          {children}
        </CardMuteContext>
      )}
    </div>
  );
}

/** カードのミュートのボタン。MutableNote の中の、ブックマークの隣に置く。できなかったわけは、ボタンの並びの下に 1 行使って出す */
export function MuteCardButton() {
  const t = useTranslations('Follow');
  const card = useContext(CardMuteContext);
  if (card === null) return null;
  return (
    <>
      {/* カード全体に広げた題のリンクより上に置いて押せるようにする */}
      <span className="relative">
        <Button
          size="icon"
          title={t('guide.mute.note')}
          disabled={card.sending}
          onClick={card.onMute}
        >
          <EyeOffIcon />
          <span className="sr-only">{t('muteNote', { title: card.title })}</span>
        </Button>
      </span>
      {card.failure !== null && (
        <div className="relative order-last basis-full text-right">
          <FollowAlert failure={card.failure} />
        </div>
      )}
    </>
  );
}
