import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { Note, NoteDraft, NoteSummary, Viewer } from '../domain/note.js';
import type { NoteRepository } from '../ports/index.js';
import { exportOwnNotes, exportVersion, readNoteMarkdown } from './export-notes.js';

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
      '選んだ下書きだけを、確認したバージョンと公開状況を付けて返す。書き出す前に変われば断り、途中で変わっても新しい内容は返さない。',
    authority: 'Issue #351 P14・P15',
    limits: '本人の下書き2件。取得順と選択順は逆。添付と実際のZIPはAPIで確かめる。',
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
      ] as const
    ).map((when) => ({
      state,
      when,
    })),
  ),
  label: ({ state, when }) => state.state + when,
  model: ({ state, when }) => {
    const status = { published_revision: state.publishedRevision, publication_state: state.state };
    const first = ['元の本文', { draft_version: 0, ...status }];
    if (when === '選択後') return '選び直し';
    if (when === '照合中に削除') return '対象外';
    if (when === '照合中に取得失敗') return 'Error: DB取得失敗';
    if (when === '応答開始後') return ['中断'];
    if (when === '後続の更新') return [first, '中断'];
    return [first, ['別の本文', { draft_version: 1, ...status }]];
  },
  driver: async ({ state, when }, observe) => {
    const ids = ['b', 'a'];
    const common: Omit<NoteDraft, 'id' | 'version' | 'body'> = {
      trashGeneration: 0,
      ownerId: viewer.userId,
      visibility: 'public',
      title: '議事録',
      tags: [],
      emoji: null,
      aiGenerated: false,
      readers: [],
      coEditors: [],
      editing: null,
      deletedAt: null,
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
      { id: 'b', version: 1, body: '別の本文', ...common },
    ];
    const edit = () => {
      drafts[0] = { ...common, id: 'a', version: 1, body: '原価メモ' };
    };
    const deps = {
      clock: { now: () => new Date(0) },
      auditLogs: { add: async () => {} },
      notes: {
        findSummaries: async () => ids.map((id) => ({ id, owner }) as NoteSummary),
        listOwnDraftsAfter: async () => {
          if (when === '照合中に取得失敗') throw new Error('DB取得失敗');
          return when === '照合中に削除' ? drafts.slice(0, 1) : drafts;
        },
      },
    };
    if (when === '選択後') edit();
    const entries: unknown[] = [];
    let started = false;
    try {
      const versions =
        when === '番号の指定なし'
          ? undefined
          : new Map([
              ['b', 1],
              ['a', 0],
            ]);
      const stream = await exportOwnNotes(deps, viewer, ids, versions);
      if (stream === null || stream === 'changed')
        return observe('ZIP', stream === null ? '対象外' : '選び直し');
      started = true;
      if (when === '応答開始後') edit();
      if (when === '後続の更新') drafts[1] = { ...common, id: 'b', version: 2, body: '原価メモ' };
      for await (const draft of stream) entries.push([draft.body, exportVersion(draft)]);
      observe('ZIP', entries);
    } catch (error) {
      observe(
        'ZIP',
        started && error instanceof Error && error.message === '選んだノートが更新された'
          ? [...entries, '中断']
          : String(error),
      );
    }
  },
  check: (_, trace, expected) => differs('ZIP', '選んだ原稿', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '更新後の原稿を含める',
      history: { enumerated: 'published選択後' },
      law: '選んだ原稿',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: ['原価メモ'] })),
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
