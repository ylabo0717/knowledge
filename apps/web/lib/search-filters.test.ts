import { describe, expect, it } from 'vitest';
import { jaNoteWords } from '../i18n/testing';
import type { AuthorCount, TagCount } from './api';
import { authorLabel, authorOptions, conditionAuthorLabel, tagOptions } from './search-filters';

const author = (handle: string, displayName: string, count: number): AuthorCount => ({
  id: `id-${handle}`,
  handle,
  displayName,
  disabled: false,
  count,
});

describe('authorOptions', () => {
  it('表示名と @ユーザー名を並べた名前で、送る値はユーザー名にする（同じ姓の人を見分けて選ぶ）', async () => {
    const asked: string[] = [];
    const options = await authorOptions('佐藤', async (q) => {
      asked.push(q);
      return [author('sato-m', '佐藤 美紀', 3), author('sato-r', '佐藤 亮', 2)];
    });
    expect(asked).toEqual(['佐藤']);
    expect(options).toEqual([
      { value: 'sato-m', label: '佐藤 美紀 @sato-m', count: 3 },
      { value: 'sato-r', label: '佐藤 亮 @sato-r', count: 2 },
    ]);
  });

  it('前後の空白を除いて空なら、API を呼ばずに空（API は空の q を断る）', async () => {
    const asked: string[] = [];
    const read = async (q: string) => {
      asked.push(q);
      return [];
    };
    expect(await authorOptions('', read)).toEqual([]);
    expect(await authorOptions(' 　', read)).toEqual([]);
    expect(asked).toEqual([]);
  });
});

describe('tagOptions', () => {
  const tags: TagCount[] = [
    { name: 'csv', count: 5 },
    { name: '測定', count: 3 },
    { name: 'csv-export', count: 2 },
  ];

  it('タグの一覧のうち名前に入力を含むものを、全角と半角・英字の大小と先頭の ＃ を問わず、数の多い順に limit 件まで', async () => {
    expect(await tagOptions('＃ＣＳＶ', async () => tags, 5)).toEqual([
      { value: 'csv', label: 'csv', count: 5 },
      { value: 'csv-export', label: 'csv-export', count: 2 },
    ]);
    expect(await tagOptions('csv', async () => tags, 1)).toEqual([
      { value: 'csv', label: 'csv', count: 5 },
    ]);
  });

  it('# で始まるタグ（API で付けられる）は、送る値に読むときに除く印を 1 つ重ねる（選んだタグで絞る）', async () => {
    expect(await tagOptions('x', async () => [{ name: '#x', count: 1 }], 5)).toEqual([
      { value: '##x', label: '#x', count: 1 },
    ]);
  });

  it('入力が空なら、一覧を読まずに空', async () => {
    let read = 0;
    expect(
      await tagOptions(
        ' ',
        async () => {
          read += 1;
          return tags;
        },
        5,
      ),
    ).toEqual([]);
    expect(read).toBe(0);
  });
});

describe('絞っている書いた人の名前', () => {
  it('ユーザー名の人がいれば候補と同じ名前、無効になった人なら「利用を終了したユーザー」、いなければ @ユーザー名', () => {
    expect(authorLabel({ displayName: '佐藤 美紀', handle: 'sato-m' })).toBe('佐藤 美紀 @sato-m');
    expect(
      conditionAuthorLabel(
        'sato-m',
        {
          displayName: '佐藤 美紀',
          handle: 'sato-m',
          disabled: false,
        },
        jaNoteWords,
      ),
    ).toBe('佐藤 美紀 @sato-m');
    expect(
      conditionAuthorLabel(
        'old',
        { displayName: '山田 太郎', handle: 'old', disabled: true },
        jaNoteWords,
      ),
    ).toBe('利用を終了したユーザー');
    expect(conditionAuthorLabel('佐藤', null, jaNoteWords)).toBe('@佐藤');
  });
});
