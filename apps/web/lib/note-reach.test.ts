import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import { noteReach } from './note-reach';

const t = wordsIn('NoteReach');

const none = { readers: 0, readersToday: 0, aiReferences: 0, likeCount: 0, backlinks: 0 };

describe('noteReach', () => {
  it('読んだ人の数を主な文にし、ほかの数を添える', () => {
    expect(
      noteReach({ readers: 1234, readersToday: 4, aiReferences: 9, likeCount: 3, backlinks: 1 }, t),
    ).toEqual({
      readers: '1,234 人に読まれました',
      details: ['今日 +4', 'AI からの参照 9 回', 'リンク 1 件', 'いいね 3'],
    });
  });

  it('0 の数は出さない', () => {
    expect(noteReach({ ...none, readers: 2 }, t)).toEqual({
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
