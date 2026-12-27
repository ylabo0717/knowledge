'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Field, FieldLabel } from '../../components/ui/field';
import { BookOpenIcon } from '../../components/ui/icons';
import { Input } from '../../components/ui/input';
import { noteIdOf } from '../../lib/admin-note';
import { ClientForm } from '../client-form';
import { form } from '../styles';

/** ノートの URL か ID を入れて、管理者としてノートを読む画面へ移る。移るだけでは読まない（読む画面で確かめてから読む） */
export function OpenNoteForm() {
  const t = useTranslations('OpenNote');
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  function open(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const id = noteIdOf(String(new FormData(event.currentTarget).get('note')));
    if (id === null) {
      setError(t('invalid'));
      return;
    }
    setError(null);
    router.push(`/admin/notes/${id}`);
  }

  return (
    <ClientForm className={form} onSubmit={open}>
      <Field>
        <FieldLabel>{t('label')}</FieldLabel>
        <Input name="note" required placeholder={t('placeholder')} />
      </Field>
      <div>
        <Button type="submit">
          <BookOpenIcon />
          {t('open')}
        </Button>
      </div>
      {error && (
        <p role="alert" className="m-0 text-danger">
          {error}
        </p>
      )}
    </ClientForm>
  );
}
