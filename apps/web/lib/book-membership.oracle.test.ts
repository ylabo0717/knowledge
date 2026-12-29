import { BOOK_NOTES_MAX } from '@knowledge/contract';
import { ORPCError } from '@orpc/client';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { setInBook } from './book-membership';

const full = Array.from({ length: BOOK_NOTES_MAX }, (_, i) => String(i));

oracleProperty({
  id: 'book-selection',
  owns: ['lib/book-membership.ts#setInBook'],
  law: {
    statement:
      '追加や除外は選んだ本の版でだけ行う。確定前に他の画面が更新したら、変更後の目次に送り直さない。',
    authority: '#346 O02、book-membership.test.ts の再送と所有者',
    limits: '本一冊で追加と除外を一度ずつ独立して扱う。',
  },
  histories: [false, true].flatMap((add) =>
    (
      [
        '一致',
        '選択後',
        '送信中',
        '別人',
        '反映済み',
        '同じ版で反映済み',
        '上限',
        '未反映',
        '送信拒否',
        '並びなし',
      ] as const
    ).map((change) => ({ add, change })),
  ),
  label: ({ add, change }) => [add ? '追加' : '除外', change].join('・'),
  model: ({ add, change }) => {
    switch (change) {
      case '一致':
        return { result: 2, writes: [add ? ['b', 'a'] : ['b']] };
      case '上限':
        return add ? { result: 'full', writes: [] } : { result: 2, writes: [full.slice(1)] };
      case '同じ版で反映済み':
        return { result: 1, writes: [] };
      case '送信中':
      case '選択後':
      case '反映済み':
        return { result: 'changed', writes: [] };
      default:
        return { result: '拒否', writes: [] };
    }
  },
  driver: async ({ add, change }, observe) => {
    const writes: string[][] = [];
    let version = change === '選択後' || change === '反映済み' ? 2 : 1;
    const noteIds =
      change === '上限'
        ? add
          ? full
          : ['a', ...full.slice(1)]
        : change === '別人'
          ? null
          : (change.endsWith('反映済み') ? add : !add)
            ? ['b', 'a']
            : ['b'];
    const current = () => ({ id: 'book', version, noteIds });
    const api = {
      get: async ({ id }: { id: string }) => {
        if (id !== 'book') throw new Error('本が違う');
        return current();
      },
      update: async (
        {
          params,
          headers,
          body,
        }: { params: { id: string }; headers: Record<string, string>; body: { noteIds: string[] } },
        options: { context: { writer: string } },
      ) => {
        if (change === '送信中') version = 2;
        if (params.id !== 'book' || options.context.writer !== 'writer') throw new Error('送信先');
        if (headers['if-match'] !== String(version))
          throw new ORPCError('CONFLICT', {
            defined: true,
            status: 409,
            data: { current: current() },
          });
        if (change === '送信拒否') throw new ORPCError('FORBIDDEN', { defined: true, status: 403 });
        if (change === '未反映') return current();
        if (change === '並びなし') return { ...current(), noteIds: null };
        writes.push(body.noteIds);
        return { ...current(), version: ++version, noteIds: body.noteIds };
      },
    };
    let result: unknown;
    try {
      result = await setInBook(
        api as unknown as Parameters<typeof setInBook>[0],
        { bookId: 'book', writer: 'writer', noteId: 'a', version: 1 },
        add,
      );
    } catch (error) {
      result = error instanceof TypeError ? String(error) : '拒否';
    }
    observe('確定', { result, writes });
  },
  check: (_, trace, expected) => differs('確定', '版と目次', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '公開した本に古い確認で追加',
      history: { enumerated: '追加・選択後' },
      law: '版と目次',
      corrupt: () => [{ checkpoint: '確定', value: { result: 3, writes: [['b', 'a']] } }],
    },
  ],
});
