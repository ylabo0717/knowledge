'use client';

import { useTranslations } from 'next-intl';
import { useEffect } from 'react';
import { opensInThisTab } from '../../lib/same-tab-click';
import { UnsavedMark } from '../../lib/unsaved-mark';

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
  useEffect(() => {
    function check(event: MouseEvent) {
      const link = event.target instanceof Element ? event.target.closest('a') : null;
      if (
        !link ||
        !opensInThisTab(event) ||
        link.target === '_blank' ||
        link.hasAttribute('download') ||
        link.pathname === location.pathname
      )
        return;
      const drafts = profileDrafts();
      if (drafts && !window.confirm(t('leaveProfile', { drafts }))) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    window.addEventListener('click', check, true);
    return () => window.removeEventListener('click', check, true);
  }, [t]);

  return null;
}
