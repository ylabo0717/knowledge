// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useNoteWords } from '../lib/use-note-words';
import ja from '../messages/ja.json';
import { AddedMessages } from './added-messages';
import { WithMessages } from './testing';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

afterEach(() => {
  refresh.mockReset();
  vi.unstubAllGlobals();
});

const Zone = () => useNoteWords().zone;

async function show(outer: string, page: string) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const place = document.body.appendChild(document.createElement('div'));
  const root = createRoot(place);
  await act(async () =>
    root.render(
      <WithMessages timeZone={outer}>
        {['一覧の 1 行目', '2 行目'].map((row) => (
          <AddedMessages key={row} messages={{ Common: ja.Common }} timeZone={page}>
            <Zone />
          </AddedMessages>
        ))}
      </WithMessages>,
    ),
  );
  const text = place.textContent;
  await act(async () => root.unmount());
  return text;
}

it('開いている間に全体設定の時間帯が変わったら、移った先のページは新しい時間帯で出し、ヘッダーも読み直す', async () => {
  expect(await show('Asia/Tokyo', 'America/New_York')).toBe('米国東部時間米国東部時間');
  expect(refresh).toHaveBeenCalledTimes(1);
  // 全体設定の画面などがほかの手段で外枠を読み直したあと、また同じ時間帯に変わっても読み直す
  await show('Asia/Tokyo', 'America/New_York');
  expect(refresh).toHaveBeenCalledTimes(2);
  // 元に戻したときも読み直す
  expect(await show('America/New_York', 'Asia/Tokyo')).toBe('日本時間日本時間');
  expect(refresh).toHaveBeenCalledTimes(3);
});

it('時間帯が変わっていなければ、読み直さない', async () => {
  expect(await show('Asia/Tokyo', 'Asia/Tokyo')).toBe('日本時間日本時間');
  expect(refresh).not.toHaveBeenCalled();
});
