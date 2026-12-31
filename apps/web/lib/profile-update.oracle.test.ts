import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { wordsIn } from '../i18n/testing';
import {
  type ProfileText,
  type ProfileUpdate,
  profileChanged,
  profileStored,
  profileUpdate,
  unsettledProfile,
} from './profile-update';

/** 保存されていると確かめたもの。欄の文字とは、前後の空白や区切りが違うことがある */
const confirmed = {
  displayName: '確かめた名前',
  introduction: { affiliation: '確かめた所属', bio: '', interests: ['確かめた興味'] },
};
const stored: ProfileText = { displayName: '佐藤', affiliation: '開発部', bio: '', interests: '' };

/** 欄ごとの書き方。none は書き換えない、space は前後に空白を足すだけ、bad は契約に合わない */
const edits = {
  displayName: { none: '佐藤', space: '佐藤 ', new: '田中', bad: ' ' },
  affiliation: { none: '開発部', space: '開発部 ', new: '総務部', bad: 'あ'.repeat(51) },
  bio: { none: '', space: ' ', new: 'DB の係', bad: 'あ'.repeat(101) },
  interests: { none: '', space: ' ', new: 'PDF、ｐｄｆ、菓子', bad: 'a、b、c、d、e、f' },
} as const;
type Edit = { [K in keyof typeof edits]: keyof (typeof edits)[K] };

const keys = <K extends keyof typeof edits>(field: K) => Object.keys(edits[field]) as Edit[K][];

/** 応答が、送ったものとどこで食い違うか */
const replies = ['same', 'displayName', 'affiliation', 'bio', 'interests'] as const;

/** 前の保存で送り、保存できたか分からない分 */
const lost = {
  なし: {},
  表示名: { displayName: '高橋' },
  自己紹介: { introduction: { affiliation: '', bio: '前の係', interests: [] } },
};
const losses = Object.keys(lost) as (keyof typeof lost)[];

const histories = keys('displayName').flatMap((displayName) =>
  keys('affiliation').flatMap((affiliation) =>
    keys('bio').flatMap((bio) =>
      keys('interests').flatMap((interests) =>
        losses.flatMap((before) =>
          replies.map((reply) => ({
            edit: { displayName, affiliation, bio, interests },
            reply,
            before,
          })),
        ),
      ),
    ),
  ),
);

/** 送るはずの内容。書き換えた分と、その分の確かめた内容 */
function expectedUpdate(edit: Edit, named: boolean, introduced: boolean): ProfileUpdate {
  return {
    ...(named && {
      displayName: edit.displayName === 'new' ? '田中' : '佐藤',
      baseDisplayName: '確かめた名前',
    }),
    ...(introduced && {
      introduction: {
        affiliation: edit.affiliation === 'new' ? '総務部' : '開発部',
        bio: edit.bio === 'new' ? 'DB の係' : '',
        interests: edit.interests === 'new' ? ['PDF', '菓子'] : [],
      },
      baseIntroduction: {
        affiliation: '確かめた所属',
        bio: '',
        interests: ['確かめた興味'],
      },
    }),
  };
}

type Answer =
  | { changed: boolean; refused: true }
  | {
      changed: boolean;
      refused: false;
      sent: ProfileUpdate;
      saved: boolean;
    };

function save({ edit, reply, before }: (typeof histories)[number]): Answer {
  const draft: ProfileText = {
    displayName: edits.displayName[edit.displayName],
    affiliation: edits.affiliation[edit.affiliation],
    bio: edits.bio[edit.bio],
    interests: edits.interests[edit.interests],
  };
  const base = unsettledProfile(stored, lost[before]);
  const changed = profileChanged(base, draft);
  const written = profileUpdate(base, draft, confirmed, {
    displayName: wordsIn('DisplayName'),
    introduction: wordsIn('Introduction'),
    input: wordsIn('InputErrors'),
  });
  if ('error' in written) return { changed, refused: true };
  const { displayName = '佐藤', introduction } = written.update;
  const me = {
    displayName,
    introduction: {
      ...(introduction ?? { affiliation: '開発部', bio: '', interests: [] }),
    },
  };
  if (reply === 'displayName') me.displayName = 'ほか';
  else if (reply === 'interests') me.introduction.interests = ['ほか'];
  else if (reply !== 'same') me.introduction[reply] = 'ほか';
  return {
    changed,
    refused: false,
    sent: written.update,
    saved: profileStored(written.update, me),
  };
}

oracleProperty({
  id: 'profile-update',
  owns: [
    'lib/profile-update.ts#profileUpdate',
    'lib/profile-update.ts#profileChanged',
    'lib/profile-update.ts#profileStored',
    'lib/profile-update.ts#unsettledProfile',
  ],
  law: {
    statement:
      'プロフィールは書き換えた分だけを送り、ほかの画面で直したほうを前の内容に戻さない。送る分には、保存されていると確かめた内容を添える。前の保存ができたか分からない分は、前の内容に戻してももう一度送る。書き換えた欄が契約に合わなければ何も送らない。送った分がすべて返ったときだけ保存済みにする。',
    authority: 'CLAUDE.md の書き込みの原則 2（送った内容と応答を比べてから保存済みにする）',
    limits:
      '4 つの欄の書き換え方（変えない・空白だけ・新しい内容・契約に合わない）、応答の食い違い 1 か所、前の保存で分からなくなった分（なし・表示名・自己紹介）のすべての組み合わせ。応答を待つ間の書き足しは edited-while-saving.test.tsx で確かめる。',
  },
  histories,
  label: ({ edit, reply, before }) =>
    `${Object.values(edit).join('/')} 応答 ${reply} 前の不明 ${before}`,
  driver: (history, observe) => {
    let answer: Answer | string;
    try {
      answer = save(history);
    } catch (error) {
      answer = String(error);
    }
    observe('保存', answer);
  },
  model: ({ edit, reply, before }): Answer => {
    const named = edit.displayName !== 'none' || before === '表示名';
    const introduced =
      before === '自己紹介' ||
      edit.affiliation !== 'none' ||
      edit.bio !== 'none' ||
      edit.interests !== 'none';
    const changed = introduced || named;
    if (Object.values(edit).includes('bad')) return { changed, refused: true };
    const sent = expectedUpdate(edit, named, introduced);
    // 送っていないほうの食い違いは、ほかの画面で直した分なので、保存できたことに変わりはない
    const saved = reply === 'same' || (reply === 'displayName' ? !sent.displayName : !introduced);
    return { changed, refused: false, sent, saved };
  },
  check: (_, trace, expected) => {
    const answer = trace.find((o) => o.checkpoint === '保存')?.value;
    return differs('保存', '送る分と保存済み', answer, expected) ?? pass;
  },
  calibrations: [
    {
      name: '確かめた内容の代わりに、書き換えた内容を添える',
      history: { enumerated: 'new/none/none/none 応答 same 前の不明 なし' },
      law: '送る分と保存済み',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: {
            ...(value as object),
            sent: { displayName: '田中', baseDisplayName: '田中' },
          },
        })),
    },
    {
      name: '表示名だけを直しても、自己紹介を送る',
      history: { enumerated: 'new/none/none/none 応答 same 前の不明 なし' },
      law: '送る分と保存済み',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: {
            ...(value as object),
            sent: {
              displayName: '田中',
              baseDisplayName: '確かめた名前',
              introduction: { affiliation: '開発部', bio: '', interests: [] },
            },
          },
        })),
    },
    {
      name: '食い違う応答でも保存済みにする',
      history: { enumerated: 'none/none/new/none 応答 bio 前の不明 なし' },
      law: '送る分と保存済み',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), saved: true },
        })),
    },
  ],
});
