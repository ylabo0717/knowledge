import { displayNameInput } from '@knowledge/contract';
import type { Words } from '../i18n/words';
import type { Introduction } from './api';
import { inputErrorText } from './input-error';
import { type IntroductionText, introductionFromText } from './introduction';

/** 設定のプロフィールの欄の文字 */
export interface ProfileText extends IntroductionText {
  displayName: string;
}

/** 保存されている文字。null は、保存できたか分からない欄。どう書いても書き換えた扱いにし、前の内容にも戻せるようにする */
export type StoredProfile = { [K in keyof ProfileText]: ProfileText[K] | null };

type SentIntroduction = Omit<Introduction, 'interestsUpdatedAt'>;

/** 送るプロフィール（PATCH /me）。自己紹介は 3 つの欄をまとめて書き換える */
export interface ProfileUpdate {
  displayName?: string;
  introduction?: SentIntroduction;
}

/** 応答が届かないか食い違ったあとの、保存されている文字。送った分は、保存できたか分からない */
export const unsettledProfile = (
  stored: ProfileText,
  { displayName, introduction }: ProfileUpdate,
): StoredProfile => ({
  ...stored,
  ...(displayName !== undefined && { displayName: null }),
  ...(introduction !== undefined && { affiliation: null, bio: null, interests: null }),
});

const introductionChanged = (stored: StoredProfile, draft: ProfileText) =>
  draft.affiliation !== stored.affiliation ||
  draft.bio !== stored.bio ||
  draft.interests !== stored.interests;

export const profileChanged = (stored: StoredProfile, draft: ProfileText): boolean =>
  draft.displayName !== stored.displayName || introductionChanged(stored, draft);

/**
 * 書き換えた分だけの、送るプロフィール。表示名だけを直した人が、ほかの画面で直した自己紹介を前の内容に戻さないよう、
 * 変えていないほうは送らない。契約に合わなければ、わけを返す
 */
export function profileUpdate(
  stored: StoredProfile,
  draft: ProfileText,
  words: {
    displayName: Words<'DisplayName'>;
    introduction: Words<'Introduction'>;
    input: Words<'InputErrors'>;
  },
): { update: ProfileUpdate } | { error: string } {
  const update: ProfileUpdate = {};
  if (draft.displayName !== stored.displayName) {
    const parsed = displayNameInput.safeParse(draft.displayName);
    if (!parsed.success) {
      return {
        error:
          inputErrorText(parsed.error, words.input, 'displayName') ?? words.displayName('invalid'),
      };
    }
    update.displayName = parsed.data;
  }
  if (introductionChanged(stored, draft)) {
    const written = introductionFromText(draft, words.introduction, words.input);
    if ('error' in written) return written;
    update.introduction = written.introduction;
  }
  return { update };
}

/** 送った内容がすべて、返ってきた自分の情報に入っているか */
export const profileStored = (
  { displayName, introduction }: ProfileUpdate,
  me: { displayName: string; introduction: SentIntroduction },
): boolean =>
  (displayName === undefined || me.displayName === displayName) &&
  (introduction === undefined || fields(me.introduction) === fields(introduction));

/** 自己紹介の書いた項目を、比べられる 1 つの文字列にする */
const fields = ({ affiliation, bio, interests }: SentIntroduction) =>
  JSON.stringify([affiliation, bio, interests]);
