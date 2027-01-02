'use client';

import { useTranslations } from 'next-intl';
import { type ReactNode, useEffect, useRef } from 'react';
import { ArrowRightIcon } from '../../components/ui/icons';
import { AvatarForm } from '../settings/avatar-form';
import { DisplayNameForm } from '../settings/display-name-form';
import { ItemName } from '../settings/item-name';

/**
 * 表示名とアイコン（任意。上げるとすぐ保存する）。表示名を保存したら、
 * ログインの前に開こうとしていたページ（?next=）へ移る。保存を待つ間にほかのページへ移っていれば（この画面は隠れて残る）飛ばさない
 */
export function WelcomeForm({
  me,
  next,
  children,
}: {
  me: { id: string; displayName: string; disabled: boolean };
  /** 戻り先。safeNextPath で確かめたもの */
  next: string;
  /** 「はじめる」のすぐ上に出す知らせ */
  children?: ReactNode;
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
        <ItemName label={tAvatar('title')} help={tAvatar('guide')}>
          <h3 id="avatar" className="m-0 font-normal text-body">
            {tAvatar('title')}
          </h3>
        </ItemName>
        <AvatarForm me={me} />
      </section>
      {children}
    </DisplayNameForm>
  );
}
