import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { Viewer } from '../domain/note.js';
import type { StartHere } from '../domain/site-guide.js';
import type { BookRepository, MarkdownRenderer, NoteRepository } from '../ports/index.js';
import { memorySettingGroup } from './memory-setting-group.js';
import { getSiteGuide, startHereFor, updateSiteGuide } from './site-guide.js';

const ADMIN: Viewer = { kind: 'session', userId: 'admin', role: 'admin' };
const people = {
  管理者: ADMIN,
  持ち主: { ...ADMIN, userId: 'owner', role: 'member' },
  読める人: { ...ADMIN, userId: 'reader', role: 'member' },
  ほかの人: { ...ADMIN, userId: 'other', role: 'member' },
} satisfies Record<string, Viewer>;
type Person = keyof typeof people;

const ID = '018f0000-0000-7000-8000-000000000001';
/** ノートか本の、ある時点の状態。ない（完全に消した）も含む */
const states = {
  note: ['公開', '指定した人だけ', '非公開', 'ゴミ箱', 'ない'],
  book: ['公開', '非公開', 'ない'],
} as const;
type State = (typeof states)['note'][number];

interface History {
  kind: StartHere['kind'];
  /** 選んだときの状態と、あとで読むときの状態 */
  chosen: State;
  later: State;
  /** そのあとに、案内の文だけを変えて保存したか */
  edited: boolean;
  reader: Person;
}

const histories = (['note', 'book'] as const).flatMap((kind) =>
  states[kind].flatMap((chosen) =>
    states[kind].flatMap((later) =>
      [false, true].flatMap((edited) =>
        (Object.keys(people) as Person[]).map(
          (reader): History => ({ kind, chosen, later, edited, reader }),
        ),
      ),
    ),
  ),
);

const owner = { id: 'owner', handle: 'owner', displayName: '持ち主' };
const visibilities = { 公開: 'public', 指定した人だけ: 'restricted', 非公開: 'private' } as const;

async function play({ kind, chosen, later, edited, reader }: History) {
  let state: State = chosen;
  const found = (of: StartHere['kind'], id: string) =>
    of !== kind || id !== ID || state === 'ない'
      ? null
      : {
          id,
          title: '最初に読む',
          owner,
          visibility: state === 'ゴミ箱' ? 'public' : visibilities[state],
          deletedAt: state === 'ゴミ箱' ? new Date(0) : null,
          readerIds: state === '指定した人だけ' ? ['reader'] : [],
          coEditorIds: [],
        };
  const deps = {
    ...memorySettingGroup<'siteGuide'>('siteGuide', null),
    clock: { now: () => new Date(0) },
    markdown: {
      render: async (html) => ({
        html,
        links: [],
        headings: [],
        excerpt: '',
        linkContexts: new Map(),
        mentions: [],
      }),
    } satisfies Pick<MarkdownRenderer, 'render'>,
    notes: {
      findById: async (id: string) => found('note', id),
    } as unknown as NoteRepository,
    books: { findById: async (id: string) => found('book', id) } as unknown as BookRepository,
    users: { findActiveByHandles: async () => [] },
    attachments: { findUploaded: async () => [] },
  };
  const view = async () => {
    const now = await getSiteGuide(deps, ADMIN);
    if (now === 'forbidden') throw new Error('管理者なので読める');
    const { defaults: _, ...content } = now;
    return content;
  };
  const base = await view();
  const choice = await updateSiteGuide(deps, ADMIN, { ...base, startHere: { kind, id: ID } }, base);
  state = later;
  if (edited) {
    const now = await view();
    const saved = await updateSiteGuide(deps, ADMIN, { ...now, ja: '書き直した' }, now);
    if (saved.kind !== 'saved') throw new Error(`文だけの変更を断った: ${saved.kind}`);
  }
  const shown = await startHereFor(deps, people[reader]);
  return { choice: choice.kind, shown: shown && { ...shown } };
}

const readable: Record<State, Person[]> = {
  公開: ['管理者', '持ち主', '読める人', 'ほかの人'],
  指定した人だけ: ['持ち主', '読める人'],
  非公開: ['持ち主'],
  ゴミ箱: [],
  ない: [],
};

oracleProperty({
  id: 'guide-start',
  owns: ['src/usecases/site-guide.ts#startHereFor', 'src/usecases/site-guide.ts#updateSiteGuide'],
  law: {
    statement:
      '管理者が選べるのは、ログインした誰もが読めるノートか本だけ。選んだあとに読めなくなった人には、題もあることも知らせない（管理者にも、持ち主が見せていないものは出さない）。選んだものが読めなくなっても、案内の文は直せて、選んだものも変わらない。',
    authority: 'issue #539 の完了条件',
    limits:
      'ノートと本、選ぶときと読むときの状態、読む人 4 通り。画面の出し方は web のテストで確かめる。',
  },
  histories,
  label: ({ kind, chosen, later, edited, reader }) =>
    `${kind} ${chosen}→${later} ${edited ? '直す ' : ''}${reader}`,
  model: ({ kind, chosen, later, reader }) => {
    const accepted = chosen === '公開';
    return {
      choice: accepted ? 'saved' : 'start_unavailable',
      shown:
        accepted && readable[later].includes(reader) ? { kind, id: ID, title: '最初に読む' } : null,
    };
  },
  driver: async (history, observe) => {
    try {
      observe('結果', await play(history));
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('結果', '読める人にだけ出す', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '読めない人に題を見せる',
      history: { enumerated: 'note 公開→非公開 ほかの人' },
      law: '読める人にだけ出す',
      corrupt: () => [
        {
          checkpoint: '結果',
          value: { choice: 'saved', shown: { kind: 'note', id: ID, title: '最初に読む' } },
        },
      ],
    },
  ],
});
