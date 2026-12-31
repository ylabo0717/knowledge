import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { wordsIn } from '../i18n/testing';
import { type ProfileText, profileChanged, profileStored, profileUpdate } from './profile-update';

const stored: ProfileText = { displayName: '佐藤', affiliation: '開発部', bio: '', interests: '' };

/** 欄ごとの書き方。none は書き換えない、space は前後に空白を足すだけ、bad は契約に合わない */
const edits = {
  displayName: { none: '佐藤', space: '佐藤 ', new: '田中', bad: ' ' },
  affiliation: { none: '開発部', new: '総務部' },
  bio: { none: '', new: 'DB の係', bad: 'あ'.repeat(101) },
  interests: { none: '', new: 'PDF、ｐｄｆ、菓子', bad: 'a、b、c、d、e、f' },
} as const;
type Edit = { [K in keyof typeof edits]: keyof (typeof edits)[K] };

const keys = <K extends keyof typeof edits>(field: K) => Object.keys(edits[field]) as Edit[K][];

/** 応答が、送ったものとどこで食い違うか */
const replies = ['same', 'displayName', 'affiliation', 'bio', 'interests'] as const;

const histories = keys('displayName').flatMap((displayName) =>
  keys('affiliation').flatMap((affiliation) =>
    keys('bio').flatMap((bio) =>
      keys('interests').flatMap((interests) =>
        replies.map((reply) => ({ edit: { displayName, affiliation, bio, interests }, reply })),
      ),
    ),
  ),
);

type Answer =
  | { changed: boolean; refused: true }
  | {
      changed: boolean;
      refused: false;
      sent: { displayName?: string; introduction?: unknown };
      saved: boolean;
    };

oracleProperty({
  id: 'profile-update',
  owns: [
    'lib/profile-update.ts#profileUpdate',
    'lib/profile-update.ts#profileChanged',
    'lib/profile-update.ts#profileStored',
  ],
  law: {
    statement:
      'プロフィールは書き換えた分だけを送り、ほかの画面で直したほうを前の内容に戻さない。書き換えた欄が契約に合わなければ何も送らない。送った分がすべて返ったときだけ保存済みにする。',
    authority: 'CLAUDE.md の書き込みの原則 2（送った内容と応答を比べてから保存済みにする）',
    limits:
      '4 つの欄の書き換え方（変えない・空白だけ・新しい内容・契約に合わない）と、応答の食い違い 1 か所のすべての組み合わせ。応答を待つ間の書き足しは edited-while-saving.test.tsx で確かめる。',
  },
  histories,
  label: ({ edit, reply }) => `${Object.values(edit).join('/')} 応答 ${reply}`,
  driver: ({ edit, reply }, observe) => {
    const draft: ProfileText = {
      displayName: edits.displayName[edit.displayName],
      affiliation: edits.affiliation[edit.affiliation],
      bio: edits.bio[edit.bio],
      interests: edits.interests[edit.interests],
    };
    const changed = profileChanged(stored, draft);
    const written = profileUpdate(stored, draft, {
      displayName: wordsIn('DisplayName'),
      introduction: wordsIn('Introduction'),
      input: wordsIn('InputErrors'),
    });
    let answer: Answer;
    if ('error' in written) answer = { changed, refused: true };
    else {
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
      answer = {
        changed,
        refused: false,
        sent: written.update,
        saved: profileStored(written.update, me),
      };
    }
    observe('保存', answer);
  },
  model: ({ edit, reply }): Answer => {
    const introduced =
      edit.affiliation !== 'none' || edit.bio !== 'none' || edit.interests !== 'none';
    const changed = introduced || edit.displayName !== 'none';
    if (Object.values(edit).includes('bad')) return { changed, refused: true };
    const sent: { displayName?: string; introduction?: unknown } = {};
    if (edit.displayName === 'space') sent.displayName = '佐藤';
    if (edit.displayName === 'new') sent.displayName = '田中';
    if (introduced) {
      sent.introduction = {
        affiliation: edit.affiliation === 'new' ? '総務部' : '開発部',
        bio: edit.bio === 'new' ? 'DB の係' : '',
        interests: edit.interests === 'new' ? ['PDF', '菓子'] : [],
      };
    }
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
      name: '表示名だけを直しても、自己紹介を送る',
      history: { enumerated: 'new/none/none/none 応答 same' },
      law: '送る分と保存済み',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: {
            ...(value as object),
            sent: {
              displayName: '田中',
              introduction: { affiliation: '開発部', bio: '', interests: [] },
            },
          },
        })),
    },
    {
      name: '食い違う応答でも保存済みにする',
      history: { enumerated: 'none/none/new/none 応答 bio' },
      law: '送る分と保存済み',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), saved: true },
        })),
    },
  ],
});
