import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useApiErrorText } from './api-error-message';
import { type FollowFailure, followFailure } from './follows';
import { noteMutes, sendNoteMute } from './note-mutes';
import { useSharedToggle } from './use-shared-toggle';

/** id のノートのミュートの状態と、変える操作。initial は画面を描いたときの状態で、この画面でまだ変えていなければこれを出す */
export function useNoteMute(id: string, initial = false) {
  const t = useTranslations('Follow');
  const errorText = useApiErrorText();
  const state = useSharedToggle(noteMutes, id);
  const muted = state?.on ?? initial;
  const [failed, setFailed] = useState<{ failure: FollowFailure; muted: boolean } | null>(null);
  // ほかのボタンで状態が変わったら、前のできなかったわけは古いので消す（描く途中で直す React の書き方）
  if (failed !== null && failed.muted !== muted) setFailed(null);
  return {
    muted,
    sending: state?.sending ?? false,
    /** 送れなかったわけ。なければ null */
    failure: failed?.failure ?? null,
    /** ミュートする（want）・解除するを送る。できたら true、送れなかったか、同じノートを送っている途中なら false */
    async send(want: boolean): Promise<boolean> {
      setFailed(null);
      try {
        return (await sendNoteMute(id, want)) !== null;
      } catch (error) {
        setFailed({ failure: followFailure(error, 'mute', want, t, errorText), muted });
        return false;
      }
    },
  };
}
