// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';

const get = vi.hoisted(() => vi.fn());
vi.mock('./api', () => ({ browserApi: { me: { get } } }));

import { refreshSignedIn } from './refresh-signed-in';
import { isWriterReplaced, writerSignedIn } from './signed-in';

beforeEach(() => {
  writerSignedIn('a', true);
  writerSignedIn('a', false);
});

it('読み直した人を、いまログインしている人として覚える', async () => {
  get.mockResolvedValueOnce({ id: 'b' });
  await refreshSignedIn();
  expect(isWriterReplaced('a')).toBe(true);
  expect(isWriterReplaced('b')).toBe(false);
  get.mockResolvedValueOnce({ id: 'a' });
  await refreshSignedIn();
  expect(isWriterReplaced('a')).toBe(false);
});

it('読み直せなければ、失敗させずに、分かっていることを変えない', async () => {
  get.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await refreshSignedIn();
  expect(isWriterReplaced('a')).toBe(true);
  expect(isWriterReplaced('b')).toBe(false);
});
