'use client';

import {
  AFFILIATION_MAX_LENGTH,
  BIO_MAX_LENGTH,
  firstOfEachTag,
  INTERESTS_INPUT_MAX,
  INTERESTS_MAX,
} from '@knowledge/contract';
import { isDefinedError, safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { type FormEvent, useId, useRef, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Field, FieldLabel } from '../../components/ui/field';
import { SaveIcon } from '../../components/ui/icons';
import { Input } from '../../components/ui/input';
import { browserApi, type Introduction } from '../../lib/api';
import { useApiErrorMessage } from '../../lib/api-error-message';
import { interestsText, introductionFromText, splitInterests } from '../../lib/introduction';
import { writtenIn } from '../../lib/written-in';
import { ClientForm } from '../client-form';
import { Failure } from '../failure-message';
import { form, hint } from '../styles';
import { ProfileDraft } from './profile-drafts';

/** 設定の画面の、userId の人の自己紹介。人のページに出す。どの欄も書かなくてよい */
export function IntroductionForm({ userId, initial }: { userId: string; initial: Introduction }) {
  const t = useTranslations('Introduction');
  const tCommon = useTranslations('Common');
  const tInput = useTranslations('InputErrors');
  const errorMessage = useApiErrorMessage();
  const locale = useLocale();
  const router = useRouter();
  const interestsHint = useId();
  const [stored, setStored] = useState(() => ({
    affiliation: initial.affiliation,
    bio: initial.bio,
    interests: interestsText(initial.interests, locale),
  }));
  const [draft, setDraft] = useState(stored);
  const dirty =
    draft.affiliation !== stored.affiliation ||
    draft.bio !== stored.bio ||
    draft.interests !== stored.interests;
  const parts = splitInterests(draft.interests);
  const interests = parts.length > INTERESTS_INPUT_MAX ? [] : firstOfEachTag(parts);
  const base = useRef(initial);
  const [pending, setPending] = useState(false);
  /** 保存できたあとの知らせ。edited は、応答を待つ間に書き換えた分がまだ保存されていない */
  const [saved, setSaved] = useState<'all' | 'edited' | null>(null);
  const [error, setError] = useState<string | null>(null);

  function change(field: keyof typeof draft, value: string) {
    setDraft({ ...draft, [field]: value });
    setSaved((now) => (now === 'all' ? null : now));
    setError(null);
  }

  function removeInterest(item: string) {
    change(
      'interests',
      interestsText(
        interests.filter((other) => other !== item),
        locale,
      ),
    );
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaved(null);
    setError(null);
    const formElement = event.currentTarget;
    const sent = writtenIn(formElement);
    const written = introductionFromText(draft, t, tInput);
    if ('error' in written) {
      setError(written.error);
      return;
    }
    const { introduction } = written;
    setPending(true);
    const result = await safe(
      browserApi.me.update(
        { introduction, baseIntroduction: base.current },
        { context: { writer: userId } },
      ),
    );
    setPending(false);
    if (result.error !== null) {
      setError(
        isDefinedError(result.error) && result.error.code === 'CONFLICT'
          ? tCommon('changedElsewhere')
          : errorMessage(result.error, t('failed')),
      );
      return;
    }
    // 送ったものが保存されたことを確かめてから、保存したと出す
    const storedIntroduction = result.data.introduction;
    if (fields(storedIntroduction) !== fields(introduction)) {
      setError(tCommon('changedElsewhere'));
      return;
    }
    base.current = result.data.introduction;
    setStored(draft);
    setSaved(writtenIn(formElement) === sent ? 'all' : 'edited');
    // 人のページを、書き換えたあとの内容で開けるようにする
    router.refresh();
  }

  return (
    <section aria-labelledby="introduction">
      <h3 id="introduction">{t('title')}</h3>
      <ClientForm className={form} onSubmit={save}>
        <Field>
          <FieldLabel>{t('affiliation')}</FieldLabel>
          <Input
            name="affiliation"
            value={draft.affiliation}
            onChange={(event) => change('affiliation', event.target.value)}
            maxLength={AFFILIATION_MAX_LENGTH}
            placeholder={t('affiliationExample')}
          />
        </Field>
        <Field>
          <FieldLabel>{t('bio')}</FieldLabel>
          <Input
            name="bio"
            value={draft.bio}
            onChange={(event) => change('bio', event.target.value)}
            maxLength={BIO_MAX_LENGTH}
            placeholder={t('bioExample')}
          />
        </Field>
        <Field>
          <FieldLabel>{t('interests')}</FieldLabel>
          <Input
            name="interests"
            value={draft.interests}
            onChange={(event) => change('interests', event.target.value)}
            placeholder={t('interestsExample')}
            aria-describedby={interestsHint}
          />
        </Field>
        <p id={interestsHint} className={`${hint} m-0`}>
          {t('interestsHint', { count: INTERESTS_MAX })}
        </p>
        {parts.length > INTERESTS_INPUT_MAX && (
          <p role="status">{t('tooMany', { count: INTERESTS_INPUT_MAX })}</p>
        )}
        {interests.length > 0 && (
          <>
            <p role="status" className={hint}>
              {t('count', { count: interests.length })}{' '}
              {parts.length > interests.length && t('duplicates')}
            </p>
            <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
              {interests.map((item, index) => (
                <li key={item} className="min-w-0">
                  <Button
                    type="button"
                    size="small"
                    aria-label={t('remove', { item })}
                    onClick={() => removeInterest(item)}
                  >
                    <span className="min-w-0 wrap-anywhere">
                      {item}
                      {index >= INTERESTS_MAX && <span className="text-danger"> {t('over')}</span>}
                    </span>
                    <span aria-hidden="true">×</span>
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
        {dirty && <ProfileDraft>{t('unsaved')}</ProfileDraft>}
        {error !== null && <Failure className="m-0">{error}</Failure>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" tone="primary" disabled={pending} data-agent-confirm={t('agent')}>
            <SaveIcon />
            {t('save')}
          </Button>
          {dirty && (
            <Button
              type="button"
              disabled={pending}
              onClick={() => {
                setDraft(stored);
                setSaved(null);
                setError(null);
              }}
            >
              {t('discard')}
            </Button>
          )}
        </div>
      </ClientForm>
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
