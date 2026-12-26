import {
  AFFILIATION_MAX_LENGTH,
  BIO_MAX_LENGTH,
  DISPLAY_NAME_MAX_LENGTH,
  INTEREST_MAX_LENGTH,
  INTERESTS_MAX,
  type InputReason,
} from '@knowledge/contract';
import type { z } from 'zod';
import type { Words } from '../i18n/words';

const TOO_LONG = {
  displayName: DISPLAY_NAME_MAX_LENGTH,
  affiliation: AFFILIATION_MAX_LENGTH,
  bio: BIO_MAX_LENGTH,
  interests: INTEREST_MAX_LENGTH,
};

/**
 * 送る前に契約で確かめて通らなかったわけを、画面の言語の文にする。field は確かめた欄で、
 * 欄をまとめて確かめたとき（自己紹介）は issue の path から分かる。当てはまる文言がなければ null
 */
export function inputErrorText(
  error: z.ZodError,
  t: Words<'InputErrors'>,
  field?: 'displayName',
): string | null {
  const issue = error.issues[0];
  if (issue === undefined) return null;
  if (issue.code === 'custom') {
    const reason: InputReason | undefined = issue.params?.reason;
    return reason === undefined ? null : t(reason);
  }
  const name = (field ?? issue.path[0]) as keyof typeof TOO_LONG;
  if (issue.code === 'too_small' && name === 'displayName') return t('displayName.required');
  if (issue.code === 'too_small' && name === 'interests') return t('interests.empty');
  if (issue.code !== 'too_big') return null;
  if (issue.origin === 'array') return t('interests.tooMany', { max: INTERESTS_MAX });
  return t(`${name}.tooLong`, { max: TOO_LONG[name] });
}
