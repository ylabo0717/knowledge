'use client';

import {
  AFFILIATION_MAX_LENGTH,
  BIO_MAX_LENGTH,
  DISPLAY_NAME_MAX_LENGTH,
  firstOfEachTag,
  INTERESTS_INPUT_MAX,
  INTERESTS_MAX,
} from '@knowledge/contract';
import { safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { type FormEvent, useId, useState } from 'react';
import { Button } from '../../components/ui/button';
import { FieldLabel, labeledRow, RowField } from '../../components/ui/field';
import { Input } from '../../components/ui/input';
import { browserApi, type Introduction } from '../../lib/api';
import { useApiErrorMessage } from '../../lib/api-error-message';
import { interestsText, splitInterests } from '../../lib/introduction';
import { announceMeChanged } from '../../lib/me-changed';
import {
  type ProfileText,
  profileChanged,
  profileStored,
  profileUpdate,
} from '../../lib/profile-update';
import { writtenIn } from '../../lib/written-in';
import { ClientForm } from '../client-form';
import { Failure } from '../failure-message';
import { actions, hint } from '../styles';
import { ProfileDraft } from './profile-drafts';

/** 設定の画面の、自分の表示名と自己紹介。人のページに出す。表示名のほかは書かなくてよい */
export function ProfileForm({
  me,
}: {
  me: { id: string; displayName: string; introduction: Introduction };
}) {
  const t = useTranslations('ProfileForm');
  const tName = useTranslations('DisplayName');
  const tIntroduction = useTranslations('Introduction');
  const tCommon = useTranslations('Common');
  const tInput = useTranslations('InputErrors');
  const errorMessage = useApiErrorMessage();
  const locale = useLocale();
  const router = useRouter();
  const interestsHint = useId();
  const [stored, setStored] = useState<ProfileText>(() => ({
    displayName: me.displayName,
    affiliation: me.introduction.affiliation,
    bio: me.introduction.bio,
    interests: interestsText(me.introduction.interests, locale),
  }));
  const [draft, setDraft] = useState(stored);
  const dirty = profileChanged(stored, draft);
  const [pending, setPending] = useState(false);
  /** 保存できたあとの知らせ。edited は、応答を待つ間に書き換えた分がまだ保存されていない */
  const [saved, setSaved] = useState<'all' | 'edited' | null>(null);
  const [error, setError] = useState<string | null>(null);

  function change(field: keyof ProfileText, value: string) {
    setDraft({ ...draft, [field]: value });
    setSaved((now) => (now === 'all' ? null : now));
    setError(null);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !dirty) return;
    setSaved(null);
    setError(null);
    const formElement = event.currentTarget;
    const sent = writtenIn(formElement);
    const written = profileUpdate(stored, draft, {
      displayName: tName,
      introduction: tIntroduction,
      input: tInput,
    });
    if ('error' in written) {
      setError(written.error);
      return;
    }
    setPending(true);
    const result = await safe(browserApi.me.update(written.update, { context: { writer: me.id } }));
    setPending(false);
    if (result.error !== null) {
      setError(errorMessage(result.error, t('failed')));
      return;
    }
    announceMeChanged();
    // 送ったものが保存されたことを確かめてから、保存したと出す
    if (!profileStored(written.update, result.data)) {
      setError(tCommon('changedElsewhere'));
      return;
    }
    setStored(draft);
    setSaved(writtenIn(formElement) === sent ? 'all' : 'edited');
    // ヘッダーの名前と人のページを、書き換えたあとの内容にする
    router.refresh();
  }

  return (
    <ClientForm className="grid grid-cols-1 gap-5" onSubmit={save}>
      <RowField>
        <FieldLabel className="font-bold">{tName('label')}</FieldLabel>
        <Input
          name="displayName"
          value={draft.displayName}
          onChange={(event) => change('displayName', event.target.value)}
          required
          maxLength={DISPLAY_NAME_MAX_LENGTH}
          autoComplete="name"
        />
      </RowField>
      <RowField>
        <FieldLabel className="font-bold">{tIntroduction('affiliation')}</FieldLabel>
        <Input
          name="affiliation"
          value={draft.affiliation}
          onChange={(event) => change('affiliation', event.target.value)}
          maxLength={AFFILIATION_MAX_LENGTH}
          placeholder={tIntroduction('affiliationExample')}
        />
      </RowField>
      <RowField>
        <FieldLabel className="font-bold">{tIntroduction('bio')}</FieldLabel>
        <Input
          name="bio"
          value={draft.bio}
          onChange={(event) => change('bio', event.target.value)}
          maxLength={BIO_MAX_LENGTH}
          placeholder={tIntroduction('bioExample')}
        />
      </RowField>
      <RowField>
        <FieldLabel className="font-bold">{tIntroduction('interests')}</FieldLabel>
        <div className="grid min-w-0 grid-cols-1 gap-2">
          <Input
            name="interests"
            value={draft.interests}
            onChange={(event) => change('interests', event.target.value)}
            placeholder={tIntroduction('interestsExample')}
            aria-describedby={interestsHint}
          />
          <p id={interestsHint} className={`${hint} m-0`}>
            {tIntroduction('interestsHint', { count: INTERESTS_MAX })}
          </p>
          <InterestChips
            text={draft.interests}
            onChange={(interests) => change('interests', interestsText(interests, locale))}
          />
        </div>
      </RowField>
      <div className={labeledRow}>
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:col-start-2">
          {dirty && <ProfileDraft>{t('unsaved')}</ProfileDraft>}
          {error !== null && <Failure className="m-0">{error}</Failure>}
          <div className={actions}>
            <Button
              type="submit"
              tone="primary"
              disabled={pending || !dirty}
              data-agent-confirm={t('agent')}
            >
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
          <p aria-live="polite" className={`${hint} m-0 empty:hidden`}>
            {saved === 'all' && t('saved')}
            {saved === 'edited' && tCommon('editedWhileSaving')}
          </p>
        </div>
      </div>
    </ClientForm>
  );
}

/** 書いた最近の興味。1 つずつ外せる。上限を超えた分と、重なりをまとめたことを知らせる */
function InterestChips({
  text,
  onChange,
}: {
  text: string;
  onChange: (interests: string[]) => void;
}) {
  const t = useTranslations('Introduction');
  const parts = splitInterests(text);
  if (parts.length > INTERESTS_INPUT_MAX) {
    return (
      <p role="status" className="m-0">
        {t('tooMany', { count: INTERESTS_INPUT_MAX })}
      </p>
    );
  }
  const interests = firstOfEachTag(parts);
  if (interests.length === 0) return null;
  return (
    <>
      <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
        {interests.map((item, index) => (
          <li key={item} className="min-w-0">
            <Button
              type="button"
              size="small"
              aria-label={t('remove', { item })}
              onClick={() => onChange(interests.filter((other) => other !== item))}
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
      <p role="status" className={`${hint} m-0 empty:hidden`}>
        {parts.length > interests.length && t('duplicates')}
      </p>
    </>
  );
}
