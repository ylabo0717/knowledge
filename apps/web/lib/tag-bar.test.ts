import { describe, expect, it } from 'vitest';
import { sharedTagName, tagBar } from './tag-bar';

const tags = [
  { name: 'api', count: 9 },
  { name: 'DB', count: 7 },
  { name: 'web', count: 5 },
  { name: '設計', count: 2 },
];

describe('人気のタグの並び', () => {
  it('数の多い順のまま、上から limit 個を出す。どれも選んでいない', () => {
    expect(tagBar(tags, { limit: 2 })).toEqual([
      { name: 'api', count: 9, selected: false },
      { name: 'DB', count: 7, selected: false },
    ]);
  });

  it('絞り込んでいるタグに印を付ける。URL の表記が違っても（全角、大文字と小文字）同じタグに付ける', () => {
    expect(tagBar(tags, { limit: 3, current: 'ｄｂ' })).toEqual([
      { name: 'api', count: 9, selected: false },
      { name: 'DB', count: 7, selected: true },
      { name: 'web', count: 5, selected: false },
    ]);
  });

  it('絞り込んでいるタグが上位に入らなくても、最後に足して見せる', () => {
    expect(tagBar(tags, { limit: 2, current: '設計' })).toEqual([
      { name: 'api', count: 9, selected: false },
      { name: 'DB', count: 7, selected: false },
      { name: '設計', count: 2, selected: true },
    ]);
  });

  it('phoneLimit を超えた分は狭い画面では出さない。絞り込んでいるタグは外せるよう、いつも出す', () => {
    const wideOnly = (current?: string) =>
      tagBar(tags, { limit: 3, phoneLimit: 1, current }).map((tag) => tag.wideOnly);
    expect(wideOnly()).toEqual([false, true, true]);
    expect(wideOnly('web')).toEqual([false, true, false]);
    expect(wideOnly('設計')).toEqual([false, true, true, undefined]);
  });

  it('絞り込んでいるタグのノートがなければ、足さない', () => {
    expect(tagBar(tags, { limit: 2, current: 'なし' })).toEqual([
      { name: 'api', count: 9, selected: false },
      { name: 'DB', count: 7, selected: false },
    ]);
  });
});

describe('集めて見せる表記', () => {
  it('同じタグが一覧にあれば一覧の表記、なければ URL の表記をそろえたもの', () => {
    expect(sharedTagName(tags, 'db')).toBe('DB');
    expect(sharedTagName(tags, ' ＧｉｔＨｕｂ　Copilot')).toBe('GitHub Copilot');
    expect(sharedTagName([], 'C++')).toBe('C++');
  });
});
