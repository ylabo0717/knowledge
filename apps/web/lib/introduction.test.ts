import { introductionInput } from '@knowledge/contract';
import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import { interestsMonth, interestsText, introductionFromText } from './introduction';

const fromText = (given: Parameters<typeof introductionFromText>[0]) =>
  introductionFromText(given, wordsIn('Introduction'), wordsIn('InputErrors'));
const text = { affiliation: '', bio: '', interests: '' };

it('最近の興味を「、」か「,」で分け、空のものと同じものを除く', () => {
  expect(
    fromText({
      ...text,
      bio: ' DB の係 ',
      interests: 'ベクトル検索、 PDF,,ｐｄｆ，菓子、',
    }),
  ).toEqual({
    introduction: { affiliation: '', bio: 'DB の係', interests: ['ベクトル検索', 'PDF', '菓子'] },
  });
  expect(fromText(text)).toEqual({
    introduction: { affiliation: '', bio: '', interests: [] },
  });
});

it('興味の数は、同じ興味をまとめたあとで数える', () => {
  expect(fromText({ ...text, interests: 'PDF、ｐｄｆ、a、b、c、d' })).toMatchObject({
    introduction: { interests: ['PDF', 'a', 'b', 'c', 'd'] },
  });
});

describe('契約に合わなければ、わけを画面の言語で返す。日本語は API の説明と同じ', () => {
  it.each([
    ['所属の長さ', { affiliation: 'あ'.repeat(51) }, 'Team or role can be up to 50 characters'],
    ['ひとことの長さ', { bio: 'あ'.repeat(101) }, '“In a few words” can be up to 100 characters'],
    ['興味の数', { interests: 'a、b、c、d、e、f' }, 'You can add up to 5 recent interests'],
    [
      '興味の長さ',
      { interests: 'あ'.repeat(31) },
      'Each recent interest can be up to 30 characters',
    ],
    [
      '制御文字だけの興味',
      { interests: 'Rust、\u0001' },
      "Recent interests can't include empty items",
    ],
  ])('%s', (_, over, en) => {
    const given = { ...text, ...over };
    const api = introductionInput.safeParse({ ...given, interests: given.interests.split('、') });
    expect(fromText(given)).toEqual({ error: api.error?.issues[0]?.message });
    expect(
      introductionFromText(given, wordsIn('Introduction', 'en'), wordsIn('InputErrors', 'en')),
    ).toEqual({ error: en });
  });
});

it.each([
  ['ja', 'ベクトル検索、障害 訓練'],
  ['en', 'ベクトル検索, 障害 訓練'],
] as const)('保存した興味を欄の文字に戻すと、同じ興味になる（%s）', (locale, written) => {
  const interests = ['ベクトル検索', '障害 訓練'];
  expect(interestsText(interests, locale)).toBe(written);
  expect(fromText({ ...text, interests: written })).toMatchObject({ introduction: { interests } });
});

it('変えた月は日本時間で決める', () => {
  expect(interestsMonth('2026-11-30T15:00:00.000Z', 'ja', 'Asia/Tokyo')).toBe('2026年12月');
  expect(interestsMonth('2026-11-30T15:00:00.000Z', 'en', 'Asia/Tokyo')).toBe('December 2026');
  expect(interestsMonth('2026-11-30T15:00:00.000Z', 'ja', 'Europe/Paris')).toBe('2026年11月');
});
