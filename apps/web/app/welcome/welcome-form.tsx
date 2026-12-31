'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import { ArrowRightIcon } from '../../components/ui/icons';
import { AvatarForm } from '../settings/avatar-form';
import { DisplayNameForm } from '../settings/display-name-form';
import { hint } from '../styles';

/**
 * 表示名とアイコン（任意。上げるとすぐ保存する）。表示名を保存したら、
 * ログインの前に開こうとしていたページ（?next=）へ移る。保存を待つ間にほかのページへ移っていれば（この画面は隠れて残る）飛ばさない
 */
export function WelcomeForm({
  me,
  next,
}: {
  me: { id: string; displayName: string; disabled: boolean };
  /** 戻り先。safeNextPath で確かめたもの */
  next: string;
}) {
  const t = useTranslations('WelcomeForm');
  const tAvatar = useTranslations('Avatar');
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  return (
    <DisplayNameForm
      submitTone="primary"
      userId={me.id}
      initial={me.displayName}
      submitLabel={
        <>
          <span>{t('start')}</span>
          <ArrowRightIcon />
        </>
      }
      onSaved={() => {
        if (shown.current) window.location.replace(next);
      }}
    >
      <section aria-labelledby="avatar">
        <h3 id="avatar">{tAvatar('title')}</h3>
        <AvatarForm me={me} />
        <p className={hint}>{tAvatar('guide')}</p>
      </section>
    </DisplayNameForm>
  );
}
