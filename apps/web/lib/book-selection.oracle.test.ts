import { ORPCError } from '@orpc/client';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { changedSelection } from './book-selection';

oracleProperty({
  id: 'book-new-chapters',
  owns: ['lib/book-selection.ts#changedSelection'],
  law: {
    statement:
      '今回初めて選んだ教材に改訂や閲覧拒否があれば選び直し、通信・認証の失敗は区別する。保存済みの章は再照合しない。',
    authority: '#347 O09・O15',
    limits: '同名の2件。公開日時の変化を保存操作の直前まで調べる。',
  },
  histories: ['なし', '既存', '新規'].flatMap((target) =>
    ['一致', '改訂', 403, 404, 401, 500, '通信断'].map((change) => ({ target, change })),
  ),
  label: ({ target, change }) => target + change,
  model: ({ target, change }) => {
    if (target !== '新規' || change === '一致') return null;
    if (change === '改訂' || change === 403 || change === 404) return 'b';
    return change;
  },
  driver: async ({ target, change }, observe) => {
    const entries =
      target === 'なし'
        ? []
        : ['a', 'b'].map((id) => ({ id, title: '同じ題', updatedAt: '時点1' }));
    let result: unknown;
    try {
      const changed = await changedSelection(entries, ['a'], async (id) => {
        if (id === (target === '既存' ? 'a' : 'b')) {
          if (typeof change === 'number') throw new ORPCError('ERROR', { status: change });
          if (change === '通信断') throw new TypeError('通信断');
          if (change === '改訂') return { updatedAt: '時点2' };
        }
        return { updatedAt: '時点1' };
      });
      result = changed === null ? null : changed.id;
    } catch (e) {
      result = e instanceof ORPCError ? e.status : e instanceof Error ? e.message : String(e);
    }
    observe('保存前', result);
  },
  check: (_, trace, expected) =>
    differs('保存前', '選び直す教材', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '通信断でも選び直しを求める',
      history: { enumerated: '新規通信断' },
      law: '選び直す教材',
      corrupt: () => [{ checkpoint: '保存前', value: 'b' }],
    },
    {
      name: '同名の別の教材を選び直す',
      history: { enumerated: '新規改訂' },
      law: '選び直す教材',
      corrupt: () => [{ checkpoint: '保存前', value: 'a' }],
    },
  ],
});
