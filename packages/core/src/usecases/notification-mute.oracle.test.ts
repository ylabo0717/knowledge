import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { wantsPublished } from '../domain/notification.js';
import { tagOf } from '../domain/tag.js';
import { isMuted, mutedOf } from './follows.js';

const at = new Date('2026-12-22T00:00:00Z');
const author = (id: string) => ({ id, handle: id, displayName: id, disabled: false });
const note = { id: 'n-1', owner: author('user-1'), tags: ['設計', 'C++'] };
const groups = ['なし', '別の対象', '一致', '先頭で一致', '末尾で一致'] as const;
type Group = (typeof groups)[number];
const histories: { person: Group; tag: Group; article: Group; own: boolean }[] = [];
for (const person of groups) {
  for (const tag of groups) {
    for (const article of groups) {
      for (const own of [true, false]) histories.push({ person, tag, article, own });
    }
  }
}

// 先頭の項目だけを見る誤りや、ID の前方一致も検出する。
function entries(group: Group, other: string, matching: string) {
  return {
    なし: [],
    別の対象: [other],
    一致: [matching],
    先頭で一致: [matching, other],
    末尾で一致: [other, matching],
  }[group];
}

oracleProperty({
  id: 'notification-mute',
  owns: ['src/usecases/follows.ts#mutedOf', 'src/usecases/follows.ts#isMuted'],
  law: {
    statement:
      '他人のノートは書いた人、タグ、ノートのいずれかをミュートすると新着から除く。自分のノートはこの判定では隠さない。',
    authority:
      'follows.ts の isMuted のコメントと follow-news.test.ts のタグの表記とノートのミュートの例',
    limits: '新着のミュート判定だけ。本人への直接通知と、ミュートを登録できるかは含めない。',
  },
  histories,
  label: ({ person, tag, article, own }) =>
    `${own ? '本人' : '他人'}・人${person}・タグ${tag}・ノート${article}`,
  model: ({ person, tag, article, own }) =>
    !own && [person, tag, article].some((group) => group !== 'なし' && group !== '別の対象'),
  driver: ({ person, tag, article, own }, observe) => {
    let result: unknown;
    try {
      const muted = mutedOf({
        authors: [],
        tags: [],
        mutedAuthors: entries(person, 'user-10', 'user-1').map((id) => ({
          author: author(id),
          at,
        })),
        mutedTags: entries(tag, 'C#', 'c++').map((name) => ({ ...tagOf(name), at })),
        mutedNotes: entries(article, 'n-10', 'n-1').map((noteId) => ({ noteId, at })),
      });
      result = isMuted(note, { userId: own ? 'user-1' : 'user-2' }, muted);
    } catch (error) {
      result = { threw: String(error) };
    }
    observe('ミュート', result);
  },
  check: (_, trace, expected) =>
    differs('ミュート', '新着から除く', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '表記が違うタグのミュートを見落とす',
      history: { enumerated: '他人・人なし・タグ一致・ノートなし' },
      law: '新着から除く',
      corrupt: () => [{ checkpoint: 'ミュート', value: false }],
    },
  ],
});

const choices = ['all', 'following', 'off'] as const;
oracleProperty({
  id: 'published-mail',
  owns: ['src/domain/notification.ts#wantsPublished'],
  law: {
    statement:
      '新着メールではミュートを優先し、フォロー中だけを選んだ人にはフォローに当たるときだけ送る',
    authority: 'notifications.test.ts の「初めて公開したノートの知らせ」',
    limits: '初めて公開したノートのメールの受け取り設定。宛先や本文の決定は含めない。',
  },
  histories: choices.flatMap((choice) =>
    [false, true].flatMap((follows) => [false, true].map((mutes) => ({ choice, follows, mutes }))),
  ),
  label: ({ choice, follows, mutes }) => `${choice}・フォロー${follows}・ミュート${mutes}`,
  model: ({ choice, follows, mutes }) => {
    if (mutes) return false;
    return { all: true, following: follows, off: false }[choice];
  },
  driver: ({ choice, follows, mutes }, observe) => {
    let result: unknown;
    try {
      result = wantsPublished(choice, { follows, mutes });
    } catch (error) {
      result = { threw: String(error) };
    }
    observe('受け取り', result);
  },
  check: (_, trace, expected) =>
    differs('受け取り', '新着メール', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'フォローがあればミュート中も送る',
      history: { enumerated: 'following・フォローtrue・ミュートtrue' },
      law: '新着メール',
      corrupt: () => [{ checkpoint: '受け取り', value: true }],
    },
  ],
});
