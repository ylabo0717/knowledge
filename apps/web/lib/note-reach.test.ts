import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import { noteReach } from './note-reach';

const t = wordsIn('NoteReach');

const none = { readers: 0, readersToday: 0, views: 0, aiReferences: 0 };

describe('noteReach', () => {
  it('読んだ人の数と回数を主な文にし、ほかの数を添える', () => {
    const reach = { readers: 1234, readersToday: 4, views: 5678, aiReferences: 9 };
    expect(noteReach(reach, t)).toEqual({
      readers: '1,234 人に計 5,678 回読まれました',
      details: ['今日 +4 人', 'AI からの参照 9 回'],
    });
  });

  it('読み返した人がいなければ、人数だけを出す', () => {
    expect(noteReach({ ...none, readers: 2, views: 2 }, t)?.readers).toBe('2 人に読まれました');
    expect(noteReach({ ...none, readers: 1, views: 2 }, t)?.readers).toBe(
      '1 人に計 2 回読まれました',
    );
    const en = wordsIn('NoteReach', 'en');
    expect(noteReach({ ...none, readers: 1, views: 2 }, en)?.readers).toBe(
      'Read 2 times by 1 person',
    );
  });

  it('0 の数は出さない', () => {
    expect(noteReach({ ...none, readers: 2, views: 2 }, t)).toEqual({
      readers: '2 人に読まれました',
      details: [],
    });
    expect(noteReach({ ...none, aiReferences: 5 }, t)).toEqual({
      readers: null,
      details: ['AI からの参照 5 回'],
    });
  });

  it('どれも 0 なら何も出さない', () => {
    expect(noteReach(none, t)).toBeNull();
  });
});
