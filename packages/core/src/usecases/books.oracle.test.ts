import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { Book, BookRepository } from '../ports/index.js';
import { deleteBook } from './books.js';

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
