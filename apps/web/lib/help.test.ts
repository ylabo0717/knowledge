import { expect, it } from 'vitest';
import { helpSections } from './help';

it('「使い方」の一覧を、届いた順のまま分類ごとに分け、ページのない分類は出さない', () => {
  const page = (slug: string, section: 'start' | 'write') => ({ slug, section, title: slug });
  const start = page('a', 'start');
  const [first, second] = [page('b', 'write'), page('c', 'write')];
  expect(helpSections([start, first, second])).toEqual([
    ['start', [start]],
    ['write', [first, second]],
  ]);
  expect(helpSections([])).toEqual([]);
});
