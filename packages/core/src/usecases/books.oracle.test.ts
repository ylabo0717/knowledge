import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteSummary } from '../domain/note.js';
import type { Book, BookRepository, BookSelection } from '../ports/index.js';
import { createBook, deleteBook, updateBook } from './books.js';

const histories = (['本人', 'ほかの人'] as const).flatMap((actor) =>
  (['private', 'public'] as const).flatMap((visibility) =>
    (['変更なし', '確認後', '削除直前', '削除済み', '同時削除'] as const).map((change) => ({
      actor,
      visibility,
      change,
    })),
  ),
);

oracleProperty({
  id: 'book-confirmed-delete',
  owns: ['src/usecases/books.ts#deleteBook'],
  law: {
    statement: '確認した版の本だけを本人が消せる。確認後に更新した本は削除直前の変更も含めて残す。',
    authority: '#345 O01 と books.test.ts の非公開の本の扱い',
    limits: '本1冊、所有者以外は一般利用者。保存先の条件付き削除はアダプター共通テストで照合する。',
  },
  histories,
  label: ({ actor, visibility, change }) => [actor, visibility, change].join('・'),
  model: ({ actor, visibility, change }) => {
    const absent = change === '削除済み' || (change === '同時削除' && actor === '本人');
    const kind = absent
      ? 'not_found'
      : actor === 'ほかの人'
        ? visibility === 'public'
          ? 'forbidden'
          : 'not_found'
        : change === '変更なし'
          ? 'deleted'
          : 'conflict';
    return { kind, 残る: !absent && kind !== 'deleted' };
  },
  driver: async ({ actor, visibility, change }, observe) => {
    const at = new Date(0);
    const book: Book = {
      id: 'b',
      owner: { id: 'u', handle: 'sato', displayName: '佐藤', disabled: false },
      title: '準備',
      emoji: null,
      description: '',
      outline: [],
      visibility,
      version: change === '確認後' ? 3 : 2,
      createdAt: at,
      updatedAt: at,
    };
    let present = change !== '削除済み';
    const books: BookRepository = {
      resumeChapters: async () => new Map(),
      findById: async (id) => (present && id === book.id ? book : null),
      delete: async (id, ownerId, version) => {
        if (change === '同時削除') present = false;
        const current = change === '削除直前' ? 3 : book.version;
        if (id !== book.id || ownerId !== book.owner.id || version !== current || !present)
          return false;
        present = false;
        return true;
      },
      create: async () => {
        throw new Error('作成');
      },
      update: async () => {
        throw new Error('更新');
      },
      findByIdempotencyKey: async () => null,
      list: async () => ({ books: [], next: null }),
    };
    let kind: unknown;
    try {
      const result = await deleteBook(
        { books },
        { kind: 'session', userId: actor === '本人' ? 'u' : 'v', role: 'member' },
        'b',
        2,
      );
      kind = result.kind;
    } catch (error) {
      kind = String(error);
    }
    observe('削除後', { kind, 残る: present });
  },
  check: (_, trace, expected) => differs('削除後', '結果と本', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '更新した本を消す',
      history: { enumerated: '本人・public・確認後' },
      law: '結果と本',
      corrupt: () => [{ checkpoint: '削除後', value: { kind: 'deleted', 残る: false } }],
    },
  ],
});

oracleProperty({
  id: 'book-selected-revision',
  owns: ['src/usecases/books.ts#createBook', 'src/usecases/books.ts#updateBook'],
  law: {
    statement: '指定された章は選択した版だけを収録し、目次に版を保存しない。',
    authority: '#347 O09',
    limits: '2章と見出し1件。保存中の改訂はPostgreSQLの並行テストでも確かめる。',
  },
  histories: [true, false].flatMap((create) =>
    [undefined, 1, 2].flatMap((first) =>
      [undefined, 2, 3].map((second) => ({ create, first, second })),
    ),
  ),
  label: ({ create, first, second }) =>
    [create ? '作成' : '更新', first ?? '任意', second ?? '任意'].join('・'),
  model: ({ create, first, second }) => {
    const ids = [...(first === 2 ? ['a'] : []), ...(second === 3 ? ['b'] : [])];
    return ids.length
      ? { kind: 'notes_unavailable', noteIds: ids }
      : {
          kind: create ? 'created' : 'updated',
          id: 'book',
          ownerId: 'u',
          title: '輪読',
          emoji: null,
          description: '',
          visibility: 'public',
          time: 0,
          outline: [
            { kind: 'heading', title: '週' },
            { kind: 'note', id: 'a' },
            { kind: 'note', id: 'b' },
          ],
        };
  },
  driver: async ({ create, first, second }, observe) => {
    const at = new Date(0);
    const viewer = { userId: 'u', role: 'member', kind: 'session' } as const;
    const book: Book = {
      id: 'book',
      title: '輪読',
      owner: { id: 'u', displayName: 'U', disabled: false, handle: 'u' },
      emoji: null,
      visibility: 'public',
      description: '',
      version: 1,
      outline: [],
      createdAt: at,
      updatedAt: at,
    };
    function rejected(check?: BookSelection) {
      if (check?.viewerId !== 'u') throw new Error('選択した人が違う');
      const noteIds = [...check.revisions].flatMap(([id, rev]) =>
        (id === 'a' ? 1 : 2) === rev ? [] : [id],
      );
      return noteIds.length ? { kind: 'notes_unavailable' as const, noteIds } : null;
    }
    const books: BookRepository = {
      resumeChapters: async () => new Map(),
      findById: async () => book,
      findByIdempotencyKey: async () => null,
      list: async () => ({ books: [], next: null }),
      delete: async () => false,
      create: async ({ at, ownerId, idempotency, ...content }, check) => {
        if (idempotency?.key !== 'key') throw new Error('再送の鍵がない');
        return (
          rejected(check) ?? {
            kind: 'created',
            book: {
              ...content,
              owner: { ...book.owner, id: ownerId },
              version: 1,
              createdAt: at,
              updatedAt: at,
            },
          }
        );
      },
      update: async (id, version, content, at, check) => {
        const { title, emoji, description, visibility, outline } = content;
        return (
          rejected(check) ?? {
            kind: 'updated',
            book: {
              id,
              owner: book.owner,
              createdAt: at,
              updatedAt: at,
              version: version + 1,
              title,
              emoji,
              description,
              visibility,
              outline,
            },
          }
        );
      },
    };
    const deps = {
      books,
      clock: { now: () => at },
      ids: { newId: () => book.id },
      notes: {
        findSummaries: async (ids: string[]) =>
          ids.map((id) => ({ id, published: true }) as NoteSummary),
      },
    };
    const outline = [
      { kind: 'heading' as const, title: '週' },
      { kind: 'note' as const, id: 'a', revision: first },
      { kind: 'note' as const, id: 'b', revision: second },
    ];
    try {
      const result = create
        ? await createBook(
            deps,
            viewer,
            { title: '輪読', emoji: null, description: '', visibility: 'public', outline },
            { key: 'key', fingerprint: 'request' },
          )
        : await updateBook(deps, viewer, book.id, 1, { outline });
      if ('opened' in result) {
        const { id, owner, title, emoji, description, visibility, updatedAt } = result.opened.book;
        observe('保存', {
          kind: result.kind,
          outline: result.opened.outline,
          id,
          ownerId: owner.id,
          title,
          emoji,
          description,
          visibility,
          time: updatedAt.getTime(),
        });
      } else
        observe(
          '保存',
          result.kind === 'notes_unavailable'
            ? { kind: result.kind, noteIds: result.noteIds }
            : result.kind,
        );
    } catch (error) {
      observe('保存', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('保存', '目次と拒否した章', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '異なる版を追加した',
      history: { enumerated: '更新・2・2' },
      law: '目次と拒否した章',
      corrupt: () => [{ checkpoint: '保存', value: { kind: 'updated' } }],
    },
  ],
});
