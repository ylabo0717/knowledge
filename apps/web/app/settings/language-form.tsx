'use client';

import { safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { type Locale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Radio, RadioGroup } from '../../components/ui/radio';
import { browserApi } from '../../lib/api';
import { useApiErrorMessage } from '../../lib/api-error-message';
import { localeNames, locales, rememberLocale } from '../../lib/locale';
import { type PendingMove, startMove } from '../../lib/pending-move';
import { settlePendingSaves } from '../../lib/pending-saves';
import { leaveUnasked } from '../../lib/unsaved-mark';
import { Failure } from '../failure-message';
import { hint } from '../styles';
import { hasProfileDraft } from './profile-form';
import { SettingRow } from './setting-row';

/** 言語を保存して読み込み直したことを、読み込み直した画面に伝える sessionStorage の鍵 */
const SAVED_KEY = 'knowledge:language-saved';

/** 保存できたことを残す。sessionStorage を使えないブラウザーでは、「保存しました」を出さないだけにする */
function leaveSavedMark() {
  try {
    sessionStorage.setItem(SAVED_KEY, '1');
  } catch {}
}

/** 保存して読み込み直したところか。次に開いたときには出さないよう、印を消す */
function takeSavedMark(): boolean {
  try {
    const left = sessionStorage.getItem(SAVED_KEY) !== null;
    sessionStorage.removeItem(SAVED_KEY);
    return left;
  } catch {
    return false;
  }
}

/**
 * 設定の、画面とメールに表示する言語。プロフィールの入力中は画面を更新し、それ以外はページごと読み込み直す
 * （前に見た画面がブラウザーに残っていて、前の言語のまま戻るのを防ぐ）。
 * 読み込み直すと送っている途中の保存が切れるので、先に済ませる。待つ間にほかのページへ移っていれば、書いている途中のことがあるので
 * 読み込み直さず、次に読み込む画面から効かせる（ほかの端末で変えたときと同じ）。
 * saved は本人が選んだ言語。まだ選んでいなければ（null）どれも選ばずに見せる。いまの画面の言語を選んだように見せると、
 * 通知のメールは日本語で届くことが分からず、その言語を押しても選べない
 */
export function LanguageForm({ saved }: { saved: Locale | null }) {
  const t = useTranslations('Language');
  const router = useRouter();
  const errorMessage = useApiErrorMessage();
  const [choice, setChoice] = useState(saved);
  const [sending, setSending] = useState(false);
  const [reloaded, setReloaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (takeSavedMark()) setReloaded(true);
  }, []);

  async function choose(next: Locale) {
    const before = choice;
    setChoice(next);
    setSending(true);
    setReloaded(false);
    setError(null);
    const move = startMove();
    const message = (await settlePendingSaves()) ? await save(next, move) : t('unsaved');
    if (message === null) return;
    setSending(false);
    setChoice(before);
    setError(message);
  }

  /** 保存できたら読み込み直し、できなければ説明を返す */
  async function save(next: Locale, move: PendingMove): Promise<string | null> {
    const result = await safe(browserApi.me.update({ locale: next }));
    if (result.error !== null) return errorMessage(result.error, t('failed'));
    rememberLocale(next);
    if (!move.stands()) {
      // 隠れて残ったこの画面に「戻る」で来たとき、選び直せるようにする
      setSending(false);
      return null;
    }
    if (hasProfileDraft()) {
      setReloaded(true);
      setSending(false);
      router.refresh();
      return null;
    }
    leaveSavedMark();
    leaveUnasked();
    window.location.reload();
    return null;
  }

  return (
    <SettingRow id="language" label={t('title')} help={t('guide')}>
      <RadioGroup
        aria-labelledby="language"
        className="flex flex-wrap gap-x-6 gap-y-1.5"
        value={choice}
        // 押せなくすると、保存できなかったときにフォーカスが残らない
        readOnly={sending}
        onValueChange={(next) => next !== null && next !== choice && choose(next)}
      >
        {locales.map((locale) => (
          <Radio key={locale} value={locale} className="flex items-center gap-1">
            <span lang={locale}>{localeNames[locale]}</span>
          </Radio>
        ))}
      </RadioGroup>
      {choice === null && <p className={`${hint} mt-1.5 mb-0`}>{t('notChosen')}</p>}
      <p aria-live="polite" className={`${hint} mt-1.5 mb-0 empty:hidden`}>
        {reloaded && t('saved')}
      </p>
      {error && <Failure className="mt-1.5 mb-0">{error}</Failure>}
    </SettingRow>
  );
}
