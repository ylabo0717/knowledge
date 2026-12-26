'use client';

import { useTranslations } from 'next-intl';
import { createContext, type ReactNode, useContext, useState } from 'react';
import { useNoteWords } from '../../../lib/use-note-words';
import { SecretNotice } from './secret-notice';

type Rotated = { url: string; secret: string; previousUntil: string };

const ShowRotated = createContext<(id: string, rotated: Rotated | null) => void>(() => {});

/** 送り先（id）の交換した値を一覧の上に出す。null なら消す */
export const useShowRotated = () => useContext(ShowRotated);

/**
 * 交換した署名の値を、一覧（children）の上に出す。横に送る表の中に置くと、幅が足りずに値が隠れるため。
 * 続けてほかの送り先を交換しても、もう受け取れない前の値を消さないよう、送り先ごとに持つ
 */
export function RotatedSecrets({ children }: { children: ReactNode }) {
  const t = useTranslations('RotateWebhookSecret');
  const { formatDateTime } = useNoteWords();
  const [shown, setShown] = useState<ReadonlyMap<string, Rotated>>(new Map());

  const show = (id: string, rotated: Rotated | null) =>
    setShown((before) => {
      const next = new Map(before);
      if (rotated === null) next.delete(id);
      else next.set(id, rotated);
      return next;
    });

  return (
    <ShowRotated value={show}>
      {[...shown].map(([id, { url, secret, previousUntil }]) => (
        <SecretNotice key={id} secret={secret}>
          {t.rich('rotated', {
            url,
            until: formatDateTime(previousUntil),
            time: (until) => <time dateTime={previousUntil}>{until}</time>,
          })}
        </SecretNotice>
      ))}
      {children}
    </ShowRotated>
  );
}
