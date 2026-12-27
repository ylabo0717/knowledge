'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { SaveIcon } from '../../components/ui/icons';
import { DisplayNameForm } from './display-name-form';

/** 設定の画面の表示名。保存したらページを読み直して、ヘッダーなどの名前も新しくする */
export function MyDisplayName({ me }: { me: { id: string; displayName: string } }) {
  const t = useTranslations('DisplayName');
  const router = useRouter();
  const [saved, setSaved] = useState(false);
  return (
    <section aria-labelledby="display-name">
      <h3 id="display-name">{t('label')}</h3>
      <DisplayNameForm
        userId={me.id}
        initial={me.displayName}
        labelledBy="display-name"
        submitLabel={
          <>
            <SaveIcon />
            {t('save')}
          </>
        }
        onEdit={() => setSaved(false)}
        onSaved={() => {
          setSaved(true);
          router.refresh();
        }}
      />
      <p aria-live="polite" className="text-meta text-muted">
        {saved ? t('saved') : ''}
      </p>
    </section>
  );
}
