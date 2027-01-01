import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { Note, NoteDraft, NoteSummary, Viewer } from '../domain/note.js';
import type { NoteRepository } from '../ports/index.js';
import {
  exportOwnNotes,
  exportVersion,
  findOwnSelection,
  readNoteMarkdown,
} from './export-notes.js';

const viewer: Viewer = { kind: 'session', role: 'member', userId: 'alice' };
const owner = { id: 'alice', handle: 'alice', displayName: 'Alice', disabled: false };
const states = [
  { publishedRevision: null, hasUnpublishedChanges: true, state: 'unpublished' },
  { publishedRevision: 1, hasUnpublishedChanges: false, state: 'published' },
  { publishedRevision: 1, hasUnpublishedChanges: true, state: 'changed' },
] as const;

oracleProperty({
  id: 'selected-draft',
  owns: [
    'src/usecases/export-notes.ts#exportOwnNotes',
    'src/usecases/export-notes.ts#findOwnSelection',
    'src/usecases/export-notes.ts#ownNotes',
    'src/usecases/export-notes.ts#exportVersion',
  ],
  law: {
    statement:
      '選んだ下書きだけを、確認したバージョンと公開状況を付けて返す。書き出す前に変われば断り、途中で変わっても新しい内容は返さない。確認に見せる題とバージョンも、選んだ下書きのものになる。',
    authority: 'Issue #351 P14・P15',
    limits: '本人の下書き3件のうち2件を選ぶ。取得順と選択順は逆。添付と実際のZIPはAPIで確かめる。',
  },
  histories: states.flatMap((state) =>
    (
      [
        'そのまま',
        '選択後',
        '応答開始後',
        '後続の更新',
        '照合中に削除',
        '照合中に取得失敗',
        '番号の指定なし',
        '番号の指定なしで読み出し中に削除',
        '番号の指定なしで他人のノートも選ぶ',
        '他人のノートも選ぶ',
        '何も選ばない',
        'すべて',
      ] as const
    ).map((when) => ({
      state,
      when,
    })),
  ),
  label: ({ state, when }) => state.state + when,
  model: ({ state, when }) => {
    const seen = [
      { id: 'a', title: '議事録', version: 0 },
      { id: 'b', title: '決定事項', version: 1 },
    ];
    const status = { published_revision: state.publishedRevision, publication_state: state.state };
    const first = ['元の本文', { draft_version: 0, ...status }];
    const all = [first, ['別の本文', { draft_version: 1, ...status }]];
    switch (when) {
      case '選択後':
        return { seen, zip: '選び直し' };
      case '照合中に削除':
      case '番号の指定なしで他人のノートも選ぶ':
      case '他人のノートも選ぶ':
      case '何も選ばない':
        return { seen: null, zip: '対象外' };
      case '照合中に取得失敗':
        return { seen: 'Error: DB取得失敗', zip: 'Error: DB取得失敗' };
      case '応答開始後':
        return { seen, zip: ['中断'] };
      case '後続の更新':
        return { seen, zip: [first, '中断'] };
      case '番号の指定なしで読み出し中に削除':
        return { seen: null, zip: [first, 'Error: 選んだノートを書き出せなくなった'] };
      case 'すべて':
        return { seen, zip: [...all, ['選ばない本文', { draft_version: 2, ...status }]] };
      default:
        return { seen, zip: all };
    }
  },
  driver: async ({ state, when }, observe) => {
    const ids = when === '何も選ばない' ? [] : ['b', 'a'];
    const others = when.endsWith('他人のノートも選ぶ');
    const missing = others || when.endsWith('に削除');
    const common: Omit<NoteDraft, 'id' | 'version' | 'body'> = {
      trashGeneration: 0,
      ownerId: viewer.userId,
      visibility: 'public',
      title: '議事録',
      tags: [],
      emoji: null,
      aiGenerated: false,
      relations: [],
      relationsChanged: false,
      readers: [],
      coEditors: [],
      editing: null,
      deletedAt: null,
      hasUnpublishedAgentEdits: false,
      pinned: false,
      acceptsComments: true,
      status: 'normal',
      createdByType: 'human',
      lastEditedByType: 'human',
      updatedAt: new Date(0),
      ...state,
    };
    const drafts: NoteDraft[] = [
      { id: 'a', version: 0, body: '元の本文', ...common },
      { id: 'b', version: 1, body: '別の本文', ...common, title: '決定事項' },
      // 選ばない下書き。「すべて」でだけ返る
      { id: 'c', version: 2, body: '選ばない本文', ...common },
    ];
    const edit = () => {
      drafts[0] = { ...common, id: 'a', version: 1, body: '原価メモ' };
    };
    const deps = {
      clock: { now: () => new Date(0) },
      auditLogs: { add: async () => {} },
      notes: {
        findSummaries: async () =>
          ids.map(
            (id) =>
              ({
                id,
                owner: others && id === 'b' ? { ...owner, id: 'bob' } : owner,
              }) as NoteSummary,
          ),
        listOwnDraftsAfter: async (
          _: string,
          __: string | null,
          ___: number,
          picked?: string[],
        ) => {
          if (when === '照合中に取得失敗') throw new Error('DB取得失敗');
          return drafts.filter(
            ({ id }) => (picked?.includes(id) ?? true) && !(missing && id === 'b'),
          );
        },
      },
    };
    observe(
      '確認に見せるもの',
      await findOwnSelection(deps, viewer.userId, ids).catch((error: unknown) => String(error)),
    );
    if (when === '選択後') edit();
    const entries: unknown[] = [];
    let started = false;
    try {
      const versions =
        when.startsWith('番号の指定なし') || when === 'すべて'
          ? undefined
          : new Map([
              ['b', 1],
              ['a', 0],
            ]);
      const stream = await exportOwnNotes(deps, viewer, when === 'すべて' ? 'all' : ids, versions);
      if (stream === null || stream === 'changed')
        return observe('ZIP', stream === null ? '対象外' : '選び直し');
      started = true;
      if (when === '応答開始後') edit();
      if (when === '後続の更新') drafts[1] = { ...common, id: 'b', version: 2, body: '原価メモ' };
      for await (const draft of stream) entries.push([draft.body, exportVersion(draft)]);
      observe('ZIP', entries);
    } catch (error) {
      const stopped = error instanceof Error && error.message === '選んだノートが更新された';
      observe('ZIP', started ? [...entries, stopped ? '中断' : String(error)] : String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('確認に見せるもの', '選んだ原稿', trace[0]?.value, expected.seen) ??
    differs('ZIP', '選んだ原稿', trace[1]?.value, expected.zip) ??
    pass,
  calibrations: [
    {
      name: '更新後の原稿を含める',
      history: { enumerated: 'published選択後' },
      law: '選んだ原稿',
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === 'ZIP' ? { ...o, value: ['原価メモ'] } : o)),
    },
  ],
});

oracleProperty({
  id: 'confirmed-markdown',
  owns: ['src/usecases/export-notes.ts#readNoteMarkdown'],
  law: {
    statement: '番号の指定があれば読めるその版だけを返す。指定がないときだけ公開中の原文を返す。',
    authority: 'Issue #353 Q06 と notes.ts の revisionAccess',
    limits: '公開中は第2版。持ち主以外の読者が公開中の版と以前の公開版を要求する。',
  },
  histories: (['public', 'restricted', 'private'] as const).flatMap((visibility) =>
    [undefined, 1, 2, 3].map((revision) => ({ visibility, revision })),
  ),
  label: ({ visibility, revision }) => visibility + String(revision),
  model: ({ visibility, revision }) =>
    visibility === 'private' || revision === 3
      ? null
      : revision === 1
        ? visibility === 'public'
          ? ['a', '91,000円']
          : null
        : ['a', '59,000円'],
  driver: async ({ visibility, revision }, observe) => {
    const published: Note = {
      number: 1,
      published: true,
      title: '見積',
      tags: [],
      emoji: null,
      aiGenerated: false,
      status: 'normal',
      createdByType: 'human',
      lastEditedByType: 'human',
      createdAt: new Date(0),
      updatedAt: new Date(0),
      renderedHtml: '',
      headings: [],
      firstPublishedAt: new Date(0),
      acceptsComments: true,
      successorId: null,
      id: 'a',
      visibility,
      owner,
      readerIds: ['bob'],
      coEditorIds: [],
      deletedAt: null,
      revision: 2,
      body: '59,000円',
    };
    const notes = {
      findById: async () => published,
      findDraft: async () => null,
      findRevision: async (_id: string, n: number) => (n === 1 ? { body: '91,000円' } : null),
    } as unknown as NoteRepository;
    try {
      const result = await readNoteMarkdown({ notes }, { ...viewer, userId: 'bob' }, 'a', revision);
      observe('原文', result === null ? null : [result.note.id, result.body]);
    } catch (error) {
      observe('原文', String(error));
    }
  },
  check: (_, trace, expected) => differs('原文', '表示した版', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '最新の原文にすり替える',
      history: { enumerated: 'public1' },
      law: '表示した版',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: ['a', '59,000円'] })),
    },
  ],
});
