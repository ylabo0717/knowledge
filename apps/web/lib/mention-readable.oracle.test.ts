// @vitest-environment jsdom

import { EditorState } from '@codemirror/state';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { mentionCompletionSource } from './mention-completion';
import { optionsAt } from './testing/complete';

const WHERE = ['本文', 'コメント'] as const;
/** API が返す、その人がノートを読めるか。ノートを送らなければ返らない */
const PEOPLE = { 読める: true, 読めない: false, 分からない: undefined } as const;
type Person = keyof typeof PEOPLE;
const persons = Object.keys(PEOPLE) as Person[];
const LAW = '読めない人だけに印を付ける';

oracleProperty({
  id: 'mention-readable',
  owns: ['lib/mention-completion.ts#mentionCompletionSource'],
  law: {
    statement:
      'コメントの @ の候補では、コメントを書いているノートについて尋ね、そのノートを読めないと分かった人だけに「ノートを読めません」を添える。本文では尋ねず、添えない。どちらも上限まで頼む',
    authority: 'issue #547 の完了条件「ノートを読めない人が分かる」',
    limits: '2 人まで。だれが読めるかは core の comment-mentions が確かめる',
  },
  histories: WHERE.flatMap((where) =>
    ['', 'さ'].flatMap((query) =>
      [[], ...persons.map((a) => [a]), ...persons.flatMap((a) => persons.map((b) => [a, b]))].map(
        (people) => ({ where, query, people }),
      ),
    ),
  ),
  label: ({ where, query, people }) => `${where}で @${query} に ${people.join('、') || 'なし'}`,
  model: ({ where, query, people }) => ({
    asked: [query, where === 'コメント' ? 'n-1' : '', 20].join('/'),
    details: people.map((person, i) =>
      where === 'コメント' && person === '読めない' ? `@u${i} · 読めません` : `@u${i}`,
    ),
  }),
  driver: async ({ where, query, people }, observe) => {
    let asked = '';
    const list = async (q: { q?: string; noteId?: string; limit?: unknown }) => {
      asked = [q.q ?? '', q.noteId ?? '', q.limit].join('/');
      const users = people.map((person, i) => {
        const canRead = PEOPLE[person];
        const user = { id: `${i}`, handle: `u${i}`, displayName: '佐藤', disabled: false };
        return { ...user, affiliation: '', ...(canRead !== undefined && { canRead }) };
      });
      return { users };
    };
    try {
      const comment = where === 'コメント' ? { noteId: 'n-1', unreadable: '読めません' } : null;
      const state = EditorState.create({
        doc: `@${query}`,
        selection: { anchor: 1 + query.length },
      });
      const result = await optionsAt(mentionCompletionSource({ users: { list } }, comment), state);
      observe('候補', { asked, details: (result?.options ?? []).map(({ detail }) => `${detail}`) });
    } catch (error) {
      observe('候補', String(error));
    }
  },
  check: (_, trace, expected) => differs('候補', LAW, trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '読めない人に印を付けない',
      history: { enumerated: 'コメントで @ に 読めない' },
      law: LAW,
      corrupt: () => [{ checkpoint: '候補', value: { asked: '/n-1/20', details: ['@u0'] } }],
    },
  ],
});
