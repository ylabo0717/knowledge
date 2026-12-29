import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { checkSuccessor } from './note.js';

const histories = [];
for (const current of [null, 'b', 'c']) {
  for (const displayed of [undefined, 'b', 'c']) {
    for (const next of [null, 'b', 'c']) {
      for (const guard of next === null ? [undefined] : [undefined, 1]) {
        for (const revision of [null, 1, 2]) {
          for (const b of [null, 'a', 'b', 'c', 'gone']) {
            for (const c of [null, 'a', 'b', 'c', 'gone']) {
              histories.push({ current, displayed, next, revision, b, c, guard, hidden: null });
              if (next && revision === 1 && guard && !current && !displayed)
                histories.push({
                  current,
                  displayed,
                  next,
                  revision,
                  b,
                  c,
                  guard,
                  hidden: next === 'b' ? 'c' : 'b',
                });
            }
          }
        }
      }
    }
  }
}

oracleProperty({
  id: 'successor',
  owns: ['src/domain/note.ts#checkSuccessor'],
  law: {
    statement:
      '代わりに読むノートは、外すときに表示していた相手と、選んだときの公開版が一致するときだけ変更する。元のノートへ戻る案内も、途中で同じノートに戻る案内も保存しない。途中を読めないときは案内の循環を知らせない。',
    authority:
      'SECURITY.md の非公開ノートの扱いと #358 R10・R11・R12。PUT /notes/{id}/status の指定を省いたときの互換性。',
    limits:
      '3件の案内の全組み合わせ。途中で完全に削除された相手も含める。表示した版は未指定か1、公開中の版は1、2か読めない。DBのロックと権限は共通テストで確認する。',
  },
  histories,
  label: (h) =>
    [h.current, h.displayed, h.next, h.revision, h.b, h.c].join('/') +
    (h.guard ? '・版指定' : '') +
    (h.hidden ?? ''),
  model: ({ current, displayed, next, revision, b, c, guard, hidden }) => {
    if (next === null)
      return displayed !== undefined && displayed !== current ? 'successor_changed' : null;
    if (revision === null) return 'successor_unavailable';
    if (guard && revision === 2) return 'successor_changed';
    // 3件なら行き止まりは、選んだ先か、もう一方にしかない。
    const endB = b === null || b === 'gone';
    const endC = c === null || c === 'gone';
    const ends = next === 'b' ? endB || (b === 'c' && endC) : endC || (c === 'b' && endB);
    if (ends) return null;
    if (hidden && (next === 'b' ? b === hidden : c === hidden)) return 'successor_unavailable';
    return 'successor_cycle';
  },
  driver: ({ current, displayed, next, revision, b, c, guard, hidden }, observe) => {
    let result: unknown;
    try {
      result = checkSuccessor(
        'a',
        current,
        next === null
          ? { successorId: null, expectedSuccessorId: displayed }
          : { successorId: next, successorRevision: guard },
        revision,
        new Map([
          ['b', { successorId: b }],
          ['c', { successorId: c }],
        ]),
        (id: string) => id !== hidden,
      );
    } catch (error) {
      result = { threw: String(error) };
    }
    observe('保存', result);
  },
  check: (_, trace, expected) => differs('保存', '案内先の確認', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '非公開の案内の存在を伝える',
      history: { enumerated: '//b/1/c/a・版指定c' },
      law: '案内先の確認',
      corrupt: () => [{ checkpoint: '保存', value: 'successor_cycle' }],
    },
    {
      name: '差し替え後も外せる',
      history: { enumerated: 'b/c//1//' },
      law: '案内先の確認',
      corrupt: () => [{ checkpoint: '保存', value: null }],
    },
    {
      name: '公開し直した候補を選べる',
      history: { enumerated: '//b/2//・版指定' },
      law: '案内先の確認',
      corrupt: () => [{ checkpoint: '保存', value: null }],
    },
    {
      name: '3件で元に戻る',
      history: { enumerated: '//b/1/c/a' },
      law: '案内先の確認',
      corrupt: () => [{ checkpoint: '保存', value: null }],
    },
  ],
});
