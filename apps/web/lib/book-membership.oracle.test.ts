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
        '目次なし',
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
        return {
          result: { version: 2, noteCount: add ? 2 : 1 },
          writes: [add ? ['b', 'a'] : ['b']],
        };
      case '上限':
        return add
          ? { result: 'full', writes: [] }
          : { result: { version: 2, noteCount: full.length - 1 }, writes: [full.slice(1)] };
      case '同じ版で反映済み':
        return { result: { version: 1, noteCount: add ? 2 : 1 }, writes: [] };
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
    const current = () => ({
      id: 'book',
      version,
      noteIds,
      noteCount: noteIds?.length,
      outline: change === '目次なし' ? null : noteIds?.map((id) => ({ kind: 'note', id })),
    });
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
        }: {
          params: { id: string };
          headers: Record<string, string>;
          body: { noteIds?: string[]; outline?: { id: string }[] };
        },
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
        const sent = body.outline?.map((entry) => entry.id) ?? body.noteIds ?? [];
        writes.push(sent);
        return { ...current(), version: ++version, noteIds: sent, noteCount: sent.length };
      },
    };
    let result: unknown;
    try {
      result = await setInBook(
        api as unknown as Parameters<typeof setInBook>[0],
        { bookId: 'book', writer: 'writer', noteId: 'a', version: 1, revision: 3 },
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
      corrupt: () => [
        {
          checkpoint: '確定',
          value: { result: { version: 3, noteCount: 2 }, writes: [['b', 'a']] },
        },
      ],
    },
  ],
});

oracleProperty({
  id: 'book-append-preview',
  owns: ['lib/book-membership.ts#setInBook'],
  law: {
    statement:
      '公開本の末尾の見出しを確かめてから、選んだ版のノートをその下に追加する。外すときは確認を求めない。',
    authority: '#346 O03、#347 O09',
    limits: '見出し2個まで。章の公開版は保存時にサーバーでも照合する。',
  },
  histories: [true, false].flatMap((adding) =>
    ['public', 'private'].flatMap((visibility) =>
      [0, 1, 2].flatMap((count) =>
        [undefined, '前回', '次回'].map((confirm) => ({ visibility, count, confirm, adding })),
      ),
    ),
  ),
  label: ({ visibility, count, confirm, adding }) =>
    [adding ? '追加' : '外す', visibility, count, confirm ?? '未確認'].join('・'),
  model: ({ visibility, count, confirm, adding }) => {
    if (!adding) return { result: { version: 2, noteCount: 0 }, sent: { noteIds: [] } };
    const last = count === 2 ? '次回' : count === 1 ? '前回' : undefined;
    if (visibility === 'public' && last && confirm !== last)
      return { result: { heading: last }, sent: null };
    const headings = ['前回', '次回'].slice(0, count).map((title) => ({ kind: 'heading', title }));
    return {
      result: { version: 2, noteCount: 1 },
      sent: { outline: [...headings, { kind: 'note', id: 'a', revision: 4 }] },
    };
  },
  driver: async ({ visibility, count, confirm, adding }, observe) => {
    let sent: unknown = null;
    const api = {
      get: async () => ({
        visibility,
        version: 1,
        noteIds: adding ? [] : ['a'],
        outline: [
          ...['前回', '次回'].slice(0, count).map((title) => ({ kind: 'heading', title })),
          ...(adding ? [] : [{ kind: 'note', id: 'a' }]),
        ],
      }),
      update: async ({ body }: { body: unknown }) => {
        sent = body;
        return { version: 2, noteIds: adding ? ['a'] : [], noteCount: adding ? 1 : 0 };
      },
    };
    const result = await setInBook(
      api as unknown as Parameters<typeof setInBook>[0],
      { bookId: 'b', noteId: 'a', version: 1, writer: 'u', revision: 4, confirmedHeading: confirm },
      adding,
    );
    observe('追加', { result, sent });
  },
  check: (_, trace, expected) =>
    differs('追加', '確認した見出しと版', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '前の見出しの確認で追加する',
      history: { enumerated: '追加・public・2・前回' },
      law: '確認した見出しと版',
      corrupt: () => [
        {
          checkpoint: '追加',
          value: { result: { version: 2, noteCount: 1 }, sent: { noteIds: ['a'] } },
        },
      ],
    },
  ],
});
