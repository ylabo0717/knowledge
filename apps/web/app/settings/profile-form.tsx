'use client';

import {
  AFFILIATION_MAX_LENGTH,
  BIO_MAX_LENGTH,
  DISPLAY_NAME_MAX_LENGTH,
  firstOfEachTag,
  INTERESTS_INPUT_MAX,
  INTERESTS_MAX,
} from '@knowledge/contract';
import { isDefinedError, safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { Button } from '../../components/ui/button';
import { FieldDescription } from '../../components/ui/field';
import { Input } from '../../components/ui/input';
import { browserApi, type Introduction } from '../../lib/api';
import { useApiErrorMessage } from '../../lib/api-error-message';
import { interestsText, splitInterests } from '../../lib/introduction';
import { announceMeChanged } from '../../lib/me-changed';
import {
  type ConfirmedProfile,
  type ProfileText,
  type ProfileUpdate,
  profileChanged,
  profileStored,
  profileUpdate,
  unsettledProfile,
} from '../../lib/profile-update';
import { UnsavedMark } from '../../lib/unsaved-mark';
import { useConfirmLeave } from '../../lib/use-confirm-leave';
import { ClientForm } from '../client-form';
import { Failure } from '../failure-message';
import { actions, hint } from '../styles';
import { RowContent, RowItem } from './row-item';

/** 保存していないプロフィールがあるか。隠れて残った画面の分も見るので、DOM で確かめる（lib/unsaved-mark.tsx） */
export const hasProfileDraft = () => document.querySelector('[data-profile-draft]') !== null;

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
  const [stored, setStored] = useState<ProfileText>(() => ({
    displayName: me.displayName,
    affiliation: me.introduction.affiliation,
    bio: me.introduction.bio,
    interests: interestsText(me.introduction.interests, locale),
  }));
  const [draft, setDraft] = useState(stored);
  const [confirmed, setConfirmed] = useState<ConfirmedProfile>(me);
  /** 送ったが、保存できたか分からない分 */
  const [unsettled, setUnsettled] = useState<ProfileUpdate>({});
  const base = unsettledProfile(stored, unsettled);
  const dirty = profileChanged(stored, draft);
  const savable = profileChanged(base, draft);
  const [pending, setPending] = useState(false);
  /** 保存できたあとの知らせを出す。応答を待つ間に書き換えていれば（dirty）、その分がまだだと知らせる */
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useConfirmLeave(() => (dirty ? t('leave') : null));

  function change(field: keyof ProfileText, value: string) {
    setDraft({ ...draft, [field]: value });
    if (!dirty) setSaved(false);
    setError(null);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !savable) return;
    setSaved(false);
    setError(null);
    const written = profileUpdate(base, draft, confirmed, {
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
      // 断られたと分かれば、何も保存されていない。応答が届かないときは、保存できたか分からない
      if (!isDefinedError(result.error)) setUnsettled(written.update);
      setError(
        isDefinedError(result.error) && result.error.code === 'CONFLICT'
          ? tCommon('changedElsewhere')
          : errorMessage(result.error, t('failed')),
      );
      return;
    }
    if (written.update.displayName !== undefined) announceMeChanged();
    // 送ったものが保存されたことを確かめてから、保存したと出す
    if (!profileStored(written.update, result.data)) {
      setUnsettled(written.update);
      setError(tCommon('changedElsewhere'));
      return;
    }
    setStored(draft);
    // 送っていないほうは、応答でほかの画面の変更が分かっても確かめたことにしない。欄には前の内容が出ている
    const { displayName = confirmed.displayName, introduction = confirmed.introduction } =
      written.update;
    setConfirmed({ displayName, introduction });
    setUnsettled({});
    setSaved(true);
    // ヘッダーの名前と人のページを、書き換えたあとの内容にする
    router.refresh();
  }

  return (
    <ClientForm className="grid grid-cols-1 gap-5" onSubmit={save}>
      <RowItem label={tName('label')}>
        <Input
          name="displayName"
          value={draft.displayName}
          onChange={(event) => change('displayName', event.target.value)}
          required
          maxLength={DISPLAY_NAME_MAX_LENGTH}
          autoComplete="name"
        />
      </RowItem>
      <RowItem label={tIntroduction('affiliation')}>
        <Input
          name="affiliation"
          value={draft.affiliation}
          onChange={(event) => change('affiliation', event.target.value)}
          maxLength={AFFILIATION_MAX_LENGTH}
          placeholder={tIntroduction('affiliationExample')}
        />
      </RowItem>
      <RowItem label={tIntroduction('bio')}>
        <Input
          name="bio"
          value={draft.bio}
          onChange={(event) => change('bio', event.target.value)}
          maxLength={BIO_MAX_LENGTH}
          placeholder={tIntroduction('bioExample')}
        />
      </RowItem>
      <RowItem label={tIntroduction('interests')}>
        <Input
          name="interests"
          value={draft.interests}
          onChange={(event) => change('interests', event.target.value)}
          placeholder={tIntroduction('interestsExample')}
        />
        <FieldDescription className={`${hint} m-0`}>
          {tIntroduction('interestsHint', { count: INTERESTS_MAX })}
        </FieldDescription>
        <InterestChips
          text={draft.interests}
          onChange={(interests) => change('interests', interestsText(interests, locale))}
        />
      </RowItem>
      <RowContent>
        {dirty && (
          <>
            <UnsavedMark />
            <p data-profile-draft role="status" className="m-0 text-meta">
              {t('unsaved')}
            </p>
          </>
        )}
        {error !== null && <Failure className="m-0">{error}</Failure>}
        <div className={actions}>
          <Button
            type="submit"
            tone="primary"
            disabled={pending || !savable}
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
                setSaved(false);
                setError(null);
              }}
            >
              {t('discard')}
            </Button>
          )}
        </div>
        <p aria-live="polite" className={`${hint} m-0 empty:hidden`}>
          {saved && (dirty ? tCommon('editedWhileSaving') : t('saved'))}
        </p>
      </RowContent>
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
