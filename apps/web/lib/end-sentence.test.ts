import { expect, it } from 'vitest';
import { endSentence } from './end-sentence';

it('句点のない文には付け、すでにある文には重ねない', () => {
  expect(endSentence('保存できませんでした')).toBe('保存できませんでした。');
  expect(endSentence('保存できませんでした。もう一度試してください。')).toBe(
    '保存できませんでした。もう一度試してください。',
  );
});

it('英語の文はピリオドで閉じ、重ねない', () => {
  expect(endSentence("Couldn't save")).toBe("Couldn't save.");
  expect(endSentence("Couldn't save. Try again.")).toBe("Couldn't save. Try again.");
});
