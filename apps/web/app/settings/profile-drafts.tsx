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

export const profileDrafts = () =>
  Array.from(document.querySelectorAll('[data-profile-draft]'), (item) => item.textContent).join(
    ' ',
  );

export function ConfirmLeavingProfile() {
  const t = useTranslations('Common');
  useConfirmLeave(() => {
    const drafts = profileDrafts();
    return drafts ? t('leaveProfile', { drafts }) : null;
  });
  return null;
}
