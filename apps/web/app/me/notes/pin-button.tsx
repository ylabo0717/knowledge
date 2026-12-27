'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, useTransition } from 'react';
import { PinIcon } from '../../../components/ui/icons';
import { Toggle } from '../../../components/ui/toggle';
import { browserApi } from '../../../lib/api';
import { useApiErrorText } from '../../../lib/api-error-message';
import { pinFailure } from '../../../lib/own-notes';
import { createRefocus } from '../../../lib/refocus';
import { CornerAlert } from '../../corner-alert';

/** 押したあとにフォーカスを戻すノート。留めると行が別の組に移ってボタンが作り直され、フォーカスが外れるため */
const refocus = createRefocus();

/**
 * 自分のノートの一覧の行の右上に置く「ピン留め」のボタン。押すたびに一覧の先頭に留める・外すを送り、一覧を読み直して並べ直す。
 * 押した状態は、押したときではなく読み直した一覧で変える
 */
export function PinButton({ id, name, pinned }: { id: string; name: string; pinned: boolean }) {
  const t = useTranslations('PinButton');
  const errorText = useApiErrorText();
  const router = useRouter();
  const ref = useRef<HTMLButtonElement>(null);
  const [sending, startSending] = useTransition();
  const [failure, setFailure] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 留めたか外したかが変わったあとに戻す（同じ組の中で並ぶときは作り直されない）
  useEffect(() => {
    // 押した人が見ているところから一覧を動かさない
    if (refocus.take(id)) ref.current?.focus({ preventScroll: true });
  }, [id, pinned]);
  useEffect(() => () => refocus.gone(id), [id]);

  const toggle = () => {
    // disabled にするとフォーカスが外れるので、送っている間は押しても何もしない
    if (sending) return;
    setFailure(null);
    startSending(async () => {
      try {
        await (pinned ? browserApi.notes.unpin({ id }) : browserApi.notes.pin({ id }));
        if (document.activeElement === ref.current) refocus.want(id);
        startSending(() => router.refresh());
      } catch (error) {
        setFailure(pinFailure(error, !pinned, t, errorText));
      }
    });
  };

  return (
    <>
      <Toggle
        ref={ref}
        base="ghost"
        tone="accent"
        size="small"
        pressed={pinned}
        onPressedChange={toggle}
        aria-label={t('pin', { name })}
        title={pinned ? t('unpin') : t('pinToTop')}
      >
        <PinIcon className={pinned ? 'fill-current' : 'text-muted'} />
        {t('personal')}
      </Toggle>
      {failure !== null && <CornerAlert onDismiss={() => setFailure(null)}>{failure}</CornerAlert>}
    </>
  );
}
