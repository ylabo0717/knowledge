'use client';

import { DISPLAY_NAME_MAX_LENGTH, displayNameInput } from '@knowledge/contract';
import { isDefinedError, safe } from '@orpc/client';
import { useTranslations } from 'next-intl';
import { type FormEvent, type ReactNode, useRef, useState } from 'react';
import { Button, type ButtonTone } from '../../components/ui/button';
import { Field, FieldLabel } from '../../components/ui/field';
import { Input } from '../../components/ui/input';
import { browserApi } from '../../lib/api';
import { useApiErrorMessage } from '../../lib/api-error-message';
import { inputErrorText } from '../../lib/input-error';
import { announceMeChanged } from '../../lib/me-changed';
import { writtenIn } from '../../lib/written-in';
import { ClientForm } from '../client-form';
import { Failure } from '../failure-message';
import { form } from '../styles';
import { ProfileDraft } from './profile-drafts';

/**
 * userId の人の表示名を決める欄。初回の画面（/welcome）と設定の画面（/settings）で使う。書いてある表示名を保存できたら
 * onSaved を呼ぶ。応答を待つ間に書き換えていれば呼ばず、まだ保存されていないと知らせる。
 * ユーザー名（URL に使う）は変えられないので、ここでは表示名だけを変える
 */
export function DisplayNameForm({
  userId,
  initial,
  labelledBy,
  submitLabel,
  submitTone,
  onSaved,
  onEdit,
  children,
}: {
  userId: string;
  initial: string;
  /** 欄の名前になる見出しの id。渡すと、見出しと同じ「表示名」を欄の上にくり返さない */
  labelledBy?: string;
  submitLabel: ReactNode;
  /** 保存のボタンが画面の主役なら primary */
  submitTone?: ButtonTone;
  onSaved: () => void;
  /** 欄を書き換えたか、もう一度保存し始めた。前に保存したという知らせを消すのに使う */
  onEdit?: () => void;
  /** 欄と保存のボタンのあいだに置くもの（初回の画面のアイコンの設定）。中のボタンは type="button" にする */
  children?: ReactNode;
}) {
  const t = useTranslations('DisplayName');
  const tCommon = useTranslations('Common');
  const tInput = useTranslations('InputErrors');
  const errorMessage = useApiErrorMessage();
  const [name, setName] = useState(initial);
  const [stored, setStored] = useState(initial);
  const dirty = onEdit !== undefined && name !== stored;
  const base = useRef(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [edited, setEdited] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onEdit?.();
    setEdited(false);
    const formElement = event.currentTarget;
    const sent = writtenIn(formElement);
    // API と同じ決まりで先に確かめ、通らなければ理由をそのまま出す
    const parsed = displayNameInput.safeParse(name);
    if (!parsed.success) {
      setError(inputErrorText(parsed.error, tInput, 'displayName') ?? t('invalid'));
      return;
    }
    const displayName = parsed.data;
    setPending(true);
    setError(null);
    const result = await safe(
      browserApi.me.update(
        { displayName, baseDisplayName: base.current },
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
    announceMeChanged();
    // 送ったものが保存されたことを確かめてから、保存したことにする
    if (result.data.displayName !== displayName) setError(tCommon('changedElsewhere'));
    else {
      base.current = result.data.displayName;
      setStored(name);
      if (writtenIn(formElement) !== sent) setEdited(true);
      else onSaved();
    }
  }

  return (
    <ClientForm className={form} onSubmit={save} onChange={onEdit}>
      <Field>
        {labelledBy === undefined && <FieldLabel>{t('label')}</FieldLabel>}
        <Input
          aria-labelledby={labelledBy}
          name="displayName"
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={DISPLAY_NAME_MAX_LENGTH}
          autoComplete="name"
        />
      </Field>
      {children}
      {error !== null && <Failure>{error}</Failure>}
      <p role="status" className="m-0 empty:hidden">
        {edited && tCommon('editedWhileSaving')}
      </p>
      {dirty && <ProfileDraft>{t('unsaved')}</ProfileDraft>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" tone={submitTone} disabled={pending} data-agent-confirm={t('agent')}>
          {submitLabel}
        </Button>
        {dirty && (
          <Button
            type="button"
            disabled={pending}
            onClick={() => {
              setName(stored);
              setEdited(false);
              setError(null);
            }}
          >
            {t('discard')}
          </Button>
        )}
      </div>
    </ClientForm>
  );
}
