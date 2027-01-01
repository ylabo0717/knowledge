import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { copiesAgentEdits, type NewRevision } from '../domain/revision.js';
import type { NoteForUpdate, NoteRepository } from '../ports/index.js';
import { type NoteDeps, publishNote, restoreRevision, updateNote } from './notes.js';

const at = new Date('2027-01-01T00:00:00Z');
const human = { kind: 'session', role: 'member', userId: 'owner' } as const;
const agent = {
  kind: 'token',
  role: 'member',
  userId: 'owner',
  tokenId: 't',
  scopes: ['notes:write'],
} as const;

/** 1 手。戻す手は、戻す先の版の番号を持つ。まだない番号なら何も起きない */
type Step = 'human' | 'agent' | 'publish' | `${'human' | 'agent'} restores ${number}`;
interface Scene {
  /** 最初の版を書いたのが人か AI か。人の版は公開してある。none は、まだ何も書いていない */
  first: 'human' | 'agent' | 'none';
  steps: Step[];
}

const WRITES: Step[] = [
  'human',
  'agent',
  'human restores 1',
  'human restores 2',
  'human restores 3',
  'human restores 4',
];
const STEPS: Step[] = [...WRITES, 'publish', 'agent restores 1', 'agent restores 2'];
const orders = (steps: Step[], length: number): Step[][] =>
  length === 0
    ? [[]]
    : orders(steps, length - 1).flatMap((before) => steps.map((step) => [...before, step]));
/** 戻す先の番号。戻す手でなければ null */
const restoredBy = (step: Step) => (step.includes('restores') ? Number(step.slice(-1)) : null);

/** 書いたものと、その中にある AI の書き込みの手数。人が続きを書いても残る */
interface Written {
  id: number;
  agentWrites: number[];
}

oracleProperty({
  id: 'agent-edits-in-draft',
  owns: [
    'src/domain/revision.ts#copiesAgentEdits',
    'src/usecases/notes.ts#updateNote',
    'src/usecases/notes.ts#overwriteDraft',
    'src/usecases/notes.ts#sessionRevision',
    'src/usecases/notes.ts#standaloneRevisions',
  ],
  law: {
    statement:
      '下書きに、公開のあとの AI の書き込みが残っているときだけ、残っていると分かる。人が続きを書いても残り、公開するか、その書き込みを含まない版に人が戻すと消える。AI の復元は AI の書き込みとして数える。複製していないノートの版は、どれも複製でできた版とはみなさない。',
    authority: 'Issue #207 と、使い方の「AI が編集する前の内容に戻すまで残ります」',
    limits:
      '手で元の内容に書き直したときは残す。公開中の版と同じ内容かは、保存先の共通テストで確かめる。',
  },
  histories: (['human', 'agent', 'none'] as const).flatMap((first) =>
    [
      ...[0, 1, 2, 3].flatMap((length) => orders(STEPS, length)),
      ...orders(WRITES, 4),
      // AI の書き込みの間にある人の版へ戻すには、5 手かかる
      ...orders(WRITES, 5).filter(
        (steps) => steps[0] === 'agent' && steps[4]?.startsWith('human restores'),
      ),
    ].map((steps): Scene => ({ first, steps })),
  ),
  label: ({ first, steps }) => [first, ...steps].join('/'),
  model: ({ first, steps }) => {
    let draft: Written = { id: 0, agentWrites: first === 'agent' ? [0] : [] };
    const revisions = first === 'none' ? [] : [draft];
    let editing = false;
    let publishedAt = first === 'human' ? 0 : -1;
    let shown = first === 'human' ? draft.id : null;
    /** 開いている人の編集を版にする */
    const close = () => {
      if (editing) revisions.push(draft);
      editing = false;
    };
    return steps.map((step, i) => {
      const turn = i + 1;
      const restored = restoredBy(step);
      const target = restored === null ? null : revisions[restored - 1];
      if (step === 'human') {
        draft = { id: turn, agentWrites: draft.agentWrites };
        editing = true;
      } else if (step === 'publish') {
        if (draft.id !== shown) {
          close();
          publishedAt = turn;
          shown = draft.id;
        }
      } else if (step === 'agent' || (target && target.id !== draft.id)) {
        close();
        draft = {
          id: target?.id ?? turn,
          agentWrites: step.startsWith('agent')
            ? [...draft.agentWrites, turn]
            : (target?.agentWrites ?? []),
        };
        revisions.push(draft);
      }
      return draft.agentWrites.some((write) => write > publishedAt);
    });
  },
  driver: async ({ first, steps }, observe) => {
    type Content = Pick<
      NoteForUpdate,
      'title' | 'tags' | 'emoji' | 'aiGenerated' | 'body' | 'relations'
    >;
    type Row = NewRevision & Content;
    const empty = { title: '', tags: [], emoji: null, aiGenerated: false, relations: [] };
    const firstRevision = {
      ...empty,
      id: 'r1',
      number: 1,
      body: '0',
      authorType: first,
      agentRevision: first === 'agent' ? 1 : null,
    } as unknown as Row;
    const revisions = first === 'none' ? [] : [firstRevision];
    let current = {
      ...empty,
      ownerId: 'owner',
      visibility: 'private',
      readers: [],
      coEditors: [],
      deletedAt: null,
      sessionGeneration: 0,
      trashGeneration: 0,
      version: 1,
      body: first === 'none' ? '' : '0',
      session: null,
      latestRevision: revisions[0] ?? null,
      publishedRevision: first === 'human' ? firstRevision : null,
      sharedRevision: null,
      lastFeedAt: null,
    } as NoteForUpdate;
    const draft = () =>
      ({
        ...current,
        id: 'n',
        publishedRevision: current.publishedRevision?.number ?? null,
      }) as never;
    /** 版を足して、足したあとの最新の版を返す */
    const add = (revision: NewRevision | null, content: Content) => {
      if (revision) revisions.push({ ...content, ...revision });
      return revisions.at(-1) ?? null;
    };
    let id = 1;
    const notes = {
      findDraft: async () => draft(),
      findRevision: async (_id: string, number: number) =>
        revisions.find((r) => r.number === number) ?? null,
      listAttachmentWriters: async () => [],
      hasSharedNotes: async () => false,
      update: async (_id: string, decide: Parameters<NoteRepository['update']>[1]) => {
        const decision = decide(current);
        if (decision.kind === 'write') {
          const { version, title, tags, emoji, aiGenerated, body, relations, history } =
            decision.update;
          const content = { title, tags, emoji, aiGenerated, body, relations };
          if (history.kind === 'standalone') {
            add(history.interrupted, current);
            add(history.revision, content);
          }
          current = {
            ...current,
            ...content,
            version,
            latestRevision: revisions.at(-1) ?? null,
            session: history.kind === 'autosave' ? { ...history.session, lastEditedAt: at } : null,
          };
        }
        return { decision, draft: draft() };
      },
      publish: async (_id: string, decide: Parameters<NoteRepository['publish']>[1]) => {
        const decision = decide(current, null);
        if (decision.kind === 'publish') {
          const latest = add(decision.publication.revision, current);
          current = {
            ...current,
            session: null,
            latestRevision: latest,
            publishedRevision: latest,
          };
        }
        return { decision, draft: draft() };
      },
    };
    const deps = {
      notes,
      ids: { newId: () => `r${++id}` },
      clock: { now: () => at },
      users: { findActiveByHandles: async () => [] },
      attachments: { findUploaded: async () => [] },
      markdown: {
        render: async () => ({
          html: '',
          links: [],
          headings: [],
          excerpt: '',
          linkContexts: new Map(),
          mentions: [],
        }),
      },
      secrets: { scan: async () => ({ findings: [], complete: true }) },
    } as unknown as NoteDeps;

    for (const [i, step] of steps.entries()) {
      const restored = restoredBy(step);
      const viewer = step.startsWith('agent') ? agent : human;
      try {
        if (restored !== null)
          await restoreRevision(deps, viewer as never, 'n', restored, current.version);
        else if (step === 'publish')
          await publishNote(deps, human, 'n', current.version, {
            publishedRevision: current.publishedRevision?.number ?? null,
            visibility: 'private',
            readers: [],
          });
        else await updateNote(deps, viewer as never, 'n', current.version, { body: String(i + 1) });
        observe(
          String(i),
          (current.latestRevision?.agentRevision ?? 0) > (current.publishedRevision?.number ?? 0),
        );
      } catch (e) {
        observe(String(i), String(e));
      }
    }
    observe('複製でできた版', revisions.filter(copiesAgentEdits).length);
  },
  check: (_, trace, expected) => {
    for (const [i, edited] of expected.entries()) {
      const wrong = differs(String(i), 'AI の書き込みが残っているか', trace[i]?.value, edited);
      if (wrong) return wrong;
    }
    const copied = trace.at(-1)?.value;
    return (
      differs('複製でできた版', '複製していないノートには、複製でできた版がない', copied, 0) ?? pass
    );
  },
  calibrations: [
    {
      name: 'AI の書き込みの間にある人の版へ戻しても、残っていると言う',
      history: {
        enumerated: 'human/agent/human restores 1/human/agent/human restores 4',
      },
      law: 'AI の書き込みが残っているか',
      corrupt: (trace) => trace.map((o, i) => (i === 4 ? { ...o, value: true } : o)),
    },
  ],
});
