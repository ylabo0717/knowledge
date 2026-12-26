'use client';

import { AFFILIATION_MAX_LENGTH, BIO_MAX_LENGTH, INTERESTS_MAX } from '@knowledge/contract';
import { safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { type FormEvent, useId, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Field, FieldLabel } from '../../components/ui/field';
import { SaveIcon } from '../../components/ui/icons';
import { Input } from '../../components/ui/input';
import { browserApi, type Introduction } from '../../lib/api';
import { useApiErrorMessage } from '../../lib/api-error-message';
import { interestsText, introductionFromText } from '../../lib/introduction';
import { writtenIn } from '../../lib/written-in';
import { Failure } from '../failure-message';
import { form, hint } from '../styles';

/** 設定の画面の、userId の人の自己紹介。人のページに出す。どの欄も書かなくてよい */
export function IntroductionForm({ userId, initial }: { userId: string; initial: Introduction }) {
  const t = useTranslations('Introduction');
  const tCommon = useTranslations('Common');
  const tInput = useTranslations('InputErrors');
  const errorMessage = useApiErrorMessage();
  const locale = useLocale();
  const router = useRouter();
  const interestsHint = useId();
  const [pending, setPending] = useState(false);
  /** 保存できたあとの知らせ。edited は、応答を待つ間に書き換えた分がまだ保存されていない */
  const [saved, setSaved] = useState<'all' | 'edited' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaved(null);
    setError(null);
    const formElement = event.currentTarget;
    const sent = writtenIn(formElement);
    const data = new FormData(formElement);
    const text = (name: string) => String(data.get(name) ?? '');
    const written = introductionFromText(
      {
        affiliation: text('affiliation'),
        bio: text('bio'),
        interests: text('interests'),
      },
      t,
      tInput,
    );
    if ('error' in written) {
      setError(written.error);
      return;
    }
    const { introduction } = written;
    setPending(true);
    const result = await safe(
      browserApi.me.update({ introduction }, { context: { writer: userId } }),
    );
    setPending(false);
    if (result.error !== null) {
      setError(errorMessage(result.error, t('failed')));
      return;
    }
    // 送ったものが保存されたことを確かめてから、保存したと出す
    const stored = result.data.introduction;
    if (fields(stored) !== fields(introduction)) {
      setError(tCommon('changedElsewhere'));
      return;
    }
    setSaved(writtenIn(formElement) === sent ? 'all' : 'edited');
    // 人のページを、書き換えたあとの内容で開けるようにする
    router.refresh();
  }

  return (
    <section aria-labelledby="introduction">
      <h3 id="introduction">{t('title')}</h3>
      <form
        className={form}
        onSubmit={save}
        onChange={() => setSaved((now) => (now === 'all' ? null : now))}
      >
        <Field>
          <FieldLabel>{t('affiliation')}</FieldLabel>
          <Input
            name="affiliation"
            defaultValue={initial.affiliation}
            maxLength={AFFILIATION_MAX_LENGTH}
            placeholder={t('affiliationExample')}
          />
        </Field>
        <Field>
          <FieldLabel>{t('bio')}</FieldLabel>
          <Input
            name="bio"
            defaultValue={initial.bio}
            maxLength={BIO_MAX_LENGTH}
            placeholder={t('bioExample')}
          />
        </Field>
        <Field>
          <FieldLabel>{t('interests')}</FieldLabel>
          <Input
            name="interests"
            defaultValue={interestsText(initial.interests, locale)}
            placeholder={t('interestsExample')}
            aria-describedby={interestsHint}
          />
        </Field>
        <p id={interestsHint} className={`${hint} m-0`}>
          {t('interestsHint', { count: INTERESTS_MAX })}
        </p>
        {error !== null && <Failure className="m-0">{error}</Failure>}
        <div>
          <Button type="submit" tone="primary" disabled={pending} data-agent-confirm={t('agent')}>
            <SaveIcon />
            {t('save')}
          </Button>
        </div>
      </form>
      <p aria-live="polite" className="text-meta text-muted">
        {saved === 'all' && t('saved')}
        {saved === 'edited' && tCommon('editedWhileSaving')}
      </p>
    </section>
  );
}

/** 自己紹介の書いた項目を、比べられる 1 つの文字列にする */
const fields = ({ affiliation, bio, interests }: Omit<Introduction, 'interestsUpdatedAt'>) =>
  JSON.stringify([affiliation, bio, interests]);
