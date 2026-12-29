import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { canRead, isAdminOverride, isListedFor, type NoteAccessInfo, type Viewer } from './note.js';

const owner = 'user-1';
const guest = 'user-10';
const admin = 'admin-1';
const viewers: Viewer[] = [
  { kind: 'session', userId: owner, role: 'member' },
  { kind: 'session', userId: guest, role: 'member' },
  { kind: 'session', userId: admin, role: 'admin' },
  { kind: 'token', userId: admin, tokenId: 't-1', scopes: ['notes:read'] },
];

// 共有相手の一覧を空にする場合と、別の人だけが残る場合を区別する。
const groups = [[], [guest], [admin], [admin, guest]];
const histories: {
  note: Omit<NoteAccessInfo, 'deletedAt'> & { published: boolean; trashed: boolean };
  viewer: Viewer;
}[] = [];
for (const visibility of ['public', 'restricted', 'private'] as const) {
  for (const readerIds of groups) {
    for (const coEditorIds of groups) {
      for (const published of [false, true]) {
        for (const trashed of [false, true]) {
          const note = { ownerId: owner, visibility, readerIds, coEditorIds, published, trashed };
          for (const viewer of viewers) histories.push({ note, viewer });
        }
      }
    }
  }
}

oracleProperty({
  id: 'search-access',
  owns: [
    'src/domain/note.ts#isListedFor',
    'src/domain/note.ts#isSharedWith',
    'src/domain/note.ts#canRead',
    'src/domain/note.ts#isAdminOverride',
  ],
  law: {
    statement:
      '検索に並ぶのはゴミ箱を除く本人のノートと共有された公開済みのノート。管理者の画面から個別に読める範囲は検索に広げず、共有済みなら管理者の特別な閲覧として扱わない。',
    authority: 'note.ts の canRead、isListedFor のコメントと note.test.ts の管理者のトークンの例',
    limits:
      '公開範囲に対する閲覧判定と一覧の資格。未公開の本文を読めるかは扱わない。非公開化の際に古い共有相手が残った入力も含める。',
  },
  histories,
  label: ({ note, viewer }) =>
    [
      note.visibility,
      note.published ? '公開済み' : '未公開',
      note.trashed ? 'ゴミ箱' : '通常',
      `読者=${note.readerIds.join(',')}`,
      `編集者=${note.coEditorIds.join(',')}`,
      viewer.kind,
      viewer.userId,
    ].join('・'),
  model: ({ note, viewer }) => {
    const shared = {
      public: [owner, guest, admin],
      restricted: [owner, ...note.readerIds, ...note.coEditorIds],
      private: [owner],
    }[note.visibility];
    const listed = note.published ? shared : [owner];
    const readable = viewer.kind === 'session' ? [...shared, admin] : shared;
    const allowed = !note.trashed && readable.includes(viewer.userId);
    return {
      listed: !note.trashed && listed.includes(viewer.userId),
      readable: allowed,
      override: allowed && !shared.includes(viewer.userId),
    };
  },
  driver: ({ note, viewer }, observe) => {
    let result: unknown;
    try {
      const current = {
        ...note,
        deletedAt: note.trashed ? new Date('2026-01-01T00:00:00Z') : null,
      };
      const readable = canRead(current, viewer);
      result = {
        listed: isListedFor(current, viewer.userId),
        readable,
        override: readable && isAdminOverride(current, viewer),
      };
    } catch (error) {
      result = { threw: String(error) };
    }
    observe('公開範囲', result);
  },
  check: (_, trace, expected) =>
    differs('公開範囲', '閲覧と一覧', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '管理者が個別に読める非公開ノートを検索にも出す',
      history: { enumerated: 'private・公開済み・通常・読者=・編集者=・session・admin-1' },
      law: '閲覧と一覧',
      corrupt: () => [
        { checkpoint: '公開範囲', value: { listed: true, readable: true, override: true } },
      ],
    },
  ],
});
