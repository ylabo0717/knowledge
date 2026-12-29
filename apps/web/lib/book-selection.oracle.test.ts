import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { changedSelection } from './book-selection';

oracleProperty({
  id: 'book-new-chapters',
  owns: ['lib/book-selection.ts#changedSelection'],
  law: {
    statement:
      '今回初めて選んだ教材に変更や閲覧失敗があれば保存を止め、既に収録した章は最新版に追従させる。',
    authority: '#347 O09・O15',
    limits: '同名の2件。公開日時の変化を保存操作の直前まで調べる。',
  },
  histories: ['なし', '既存', '新規'].flatMap((target) =>
    ['一致', '改訂', '読めない'].map((change) => ({ target, change })),
  ),
  label: ({ target, change }) => target + change,
  model: ({ target, change }) => (target === '新規' && change !== '一致' ? 'b' : null),
  driver: async ({ target, change }, observe) => {
    const entries =
      target === 'なし'
        ? []
        : ['a', 'b'].map((id) => ({ id, title: '同じ題', updatedAt: '時点1' }));
    let result: unknown;
    try {
      const changed = await changedSelection(entries, ['a'], async (id) => {
        if (id === (target === '既存' ? 'a' : 'b')) {
          if (change === '読めない') throw new Error('404');
          if (change === '改訂') return { updatedAt: '時点2' };
        }
        return { updatedAt: '時点1' };
      });
      result = changed === null ? null : changed.id;
    } catch (e) {
      result = String(e);
    }
    observe('保存前', result);
  },
  check: (_, trace, expected) =>
    differs('保存前', '選び直す教材', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '同名の別の教材を選び直す',
      history: { enumerated: '新規改訂' },
      law: '選び直す教材',
      corrupt: () => [{ checkpoint: '保存前', value: 'a' }],
    },
  ],
});
