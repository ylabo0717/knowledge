import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { type BookContent, type BooksApi, bookSaver } from './book-saver';

oracleProperty({
  id: 'book-saved-chapters',
  owns: ['lib/book-saver.ts#bookSaver'],
  law: {
    statement: '本に戻ったら、最後に保存できた章だけは再公開されても選び直さなくてよい。',
    authority: '#347 O09',
    limits: '新規・編集の各画面で保存を1度試みて戻る。応答を失った保存の復旧は通常テストで調べる。',
  },
  histories: ['作成', '編集'].flatMap((mode) =>
    ['成功', '失敗'].flatMap((result) =>
      ['空', '入れ替え'].map((outline) => ({ mode, result, outline })),
    ),
  ),
  label: ({ mode, result, outline }) => mode + result + outline,
  model: ({ mode, result, outline }) => {
    const before = mode === '作成' ? [] : ['a'];
    return [before, result === '失敗' ? before : outline === '空' ? [] : ['b']];
  },
  driver: async ({ mode, result, outline }, observe) => {
    const opened = mode === '作成' ? null : { id: 'book', version: 1, noteIds: ['a'] };
    const noteIds = outline === '空' ? [] : ['b'];
    const content: BookContent = {
      title: '輪読会',
      emoji: null,
      description: '',
      visibility: 'private',
      outline: noteIds.map((id) => ({ kind: 'note', id })),
    };
    const reply = async () => {
      if (result === '失敗') throw new TypeError('通信断');
      return { ...content, id: 'book', version: opened ? 2 : 1, noteIds };
    };
    try {
      const saver = bookSaver(
        { create: reply, update: reply } as unknown as BooksApi,
        opened,
        'u',
        () => 'key',
      );
      const before = saver.savedNoteIds();
      await saver.save(content);
      observe('章', [before, saver.savedNoteIds()]);
    } catch (error) {
      observe('章', String(error));
    }
  },
  check: (_, trace, expected) => differs('章', '照合から外す章', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '編集画面を開いた時点から章を更新しない',
      history: { enumerated: '編集成功入れ替え' },
      law: '照合から外す章',
      corrupt: () => [{ checkpoint: '章', value: [['a'], ['a']] }],
    },
  ],
});
