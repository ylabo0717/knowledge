import { displayNameInput } from '@knowledge/contract';
import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import { inputErrorText } from './input-error';

const problem = (name: string) => {
  const { error } = displayNameInput.safeParse(name);
  if (error === undefined) throw new Error('通ってしまった');
  return {
    ja: inputErrorText(error, wordsIn('InputErrors'), 'displayName'),
    en: inputErrorText(error, wordsIn('InputErrors', 'en'), 'displayName'),
    api: error.issues[0]?.message,
  };
};

describe('送る前の検証で通らなかったわけ（inputErrorText）', () => {
  it.each([
    ['', 'Enter a display name'],
    ['  ', 'Enter a display name'],
    ['あ'.repeat(51), 'Display name can be up to 50 characters'],
    ['a\u202Eb', "Characters that change text direction aren't allowed"],
    ['\u200D', 'Enter at least one visible character'],
  ])('表示名 %j は、画面の言語の文にする。日本語は API の説明と同じ', (name, en) => {
    const shown = problem(name);
    expect(shown.en).toBe(en);
    expect(shown.ja).toBe(shown.api);
  });
});
