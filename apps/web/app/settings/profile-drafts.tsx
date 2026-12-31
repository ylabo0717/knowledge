'use client';

import { useTranslations } from 'next-intl';
import { UnsavedMark } from '../../lib/unsaved-mark';
import { useConfirmLeave } from '../../lib/use-confirm-leave';

export function ProfileDraft({ children }: { children: string }) {
  return (
    <>
      <UnsavedMark />
      <p data-profile-draft role="status" className="m-0 text-meta">
        {children}
      </p>
    </>
  );
}

/** 保存していないプロフィールがあれば、その知らせ */
export const profileDraft = () => document.querySelector('[data-profile-draft]')?.textContent;

export function ConfirmLeavingProfile() {
  const t = useTranslations('Common');
  useConfirmLeave(() => {
    const drafts = profileDraft();
    return drafts ? t('leaveProfile', { drafts }) : null;
  });
  return null;
}
