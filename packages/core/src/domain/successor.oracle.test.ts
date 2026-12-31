import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { checkSuccessor } from './note.js';

const cases = [];
for (const current of [null, 'b', 'c']) {
  for (const displayed of [undefined, 'b', 'c', null]) {
    for (const next of [null, 'b', 'c']) {
      if (displayed === null && next === null) continue;
      for (const guard of next === null ? [undefined] : [undefined, 1]) {
        for (const revision of [null, 1, 2]) {
          for (const b of [null, 'a', 'b', 'c', 'gone']) {
            for (const c of [null, 'a', 'b', 'c', 'gone']) {
              cases.push({ current, displayed, next, revision, b, c, guard, hidden: null });
              if (
                next &&
                revision === 1 &&
                guard &&
                ((!current && displayed === undefined) || (displayed === null && current !== next))
              )
                cases.push({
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

const histories = cases.flatMap((h) => {
  const marked = { ...h, marked: true, mark: false };
  if (h.current || h.revision !== 1) return [marked];
  return [marked, { ...h, marked: false, mark: false }, { ...h, marked: false, mark: true }];
});

oracleProperty({
  id: 'successor',
  owns: ['src/domain/note.ts#checkSuccessor'],
  law: {
    statement:
      '代わりに読むノートは、選ぶときや外すときに表示していた相手と、選んだときの公開版が一致するときだけ変更する。読める範囲で同じノートに戻る案内は保存しない。読めない先は行き止まりと区別せず、印がなければリンクだけの指定は無視する。',
    authority:
      '#448 と SECURITY.md の非公開ノートの扱いと #358 R10・R11・R12。PUT /notes/{id}/status の指定を省いたときの互換性。',
    limits:
      '3件の案内の全組み合わせ。途中で完全に削除された相手も含める。表示した版は未指定か1、公開中の版は1、2か読めない。DBのロックと権限は共通テストで確認する。',
  },
  histories,
  label: (h) =>
    [h.current, h.displayed === null ? 'なし' : h.displayed, h.next, h.revision, h.b, h.c].join(
      '/',
    ) +
    (h.guard ? '・版指定' : '') +
    (h.hidden ?? '') +
    (h.marked ? '' : h.mark ? '印を付ける' : '印なし'),
  model: ({ current, displayed, next, revision, b, c, guard, hidden, mark, marked }) => {
    if (!mark && !marked) return null;
    if (next === null)
      return displayed !== undefined && displayed !== current ? 'successor_replaced' : null;
    if (displayed !== undefined && displayed !== (current === hidden ? null : current))
      return 'successor_replaced';
    if (revision === null) return 'successor_unavailable';
    if (guard && revision === 2) return 'successor_republished';
    // 3件なら行き止まりは、選んだ先か、もう一方にしかない。
    const endB = hidden === 'b' || b === null || b === 'gone';
    const endC = hidden === 'c' || c === null || c === 'gone';
    const ends = next === 'b' ? endB || (b === 'c' && endC) : endC || (c === 'b' && endB);
    if (ends) return null;
    return 'successor_cycle';
  },
  driver: ({ current, displayed, next, revision, b, c, guard, hidden, marked, mark }, observe) => {
    let result: unknown;
    try {
      result = checkSuccessor(
        'a',
        { status: marked ? 'outdated' : 'normal', successorId: current },
        {
          status: mark ? 'outdated' : undefined,
          ...(next === null
            ? { successorId: null, expectedSuccessorId: displayed }
            : { successorId: next, successorRevision: guard, expectedSuccessorId: displayed }),
        },
        revision,
        new Map([
          [
            'b',
            {
              get successorId() {
                if (hidden === 'b') throw new Error('不可視のリンク');
                return b;
              },
            },
          ],
          [
            'c',
            {
              get successorId() {
                if (hidden === 'c') throw new Error('不可視のリンク');
                return c;
              },
            },
          ],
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
      name: '古い画面から別の案内を上書きできる',
      history: { enumerated: 'c/b/b/1//・版指定' },
      law: '案内先の確認',
      corrupt: () => [{ checkpoint: '保存', value: null }],
    },
    {
      name: '非公開の案内の存在を伝える',
      history: { enumerated: '//b/1/c/a・版指定c' },
      law: '案内先の確認',
      corrupt: () => [{ checkpoint: '保存', value: 'successor_unavailable' }],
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

const clearCases = [];
for (const visible of [undefined, null, 'b', 'c', 'hidden']) {
  for (const expected of [undefined, null, 'b', 'c']) {
    clearCases.push({ visible, expected });
  }
}
oracleProperty({
  id: 'clear-outdated',
  owns: ['src/domain/note.ts#checkSuccessor'],
  law: {
    statement:
      '印を外す操作で、確認後に付いたり差し替わったりした案内を消さない。案内が読めない場合は「なし」と同じ扱いにする。',
    authority: '#461、公開中の案内を見てから解除する。',
    limits:
      '持ち主が、印を付けたノートから直接解除するか、解除済みの操作を再送。再公開は別に確認する。',
  },
  histories: clearCases,
  label: (h) => `${String(h.visible)}/${String(h.expected)}`,
  model: ({ visible, expected }) => {
    if (visible === undefined) return null;
    const matches =
      visible === 'b' ? expected === 'b' : visible === 'c' ? expected === 'c' : expected == null;
    return matches ? null : 'successor_replaced';
  },
  driver: ({ visible, expected }, observe) => {
    try {
      observe(
        '解除',
        checkSuccessor(
          'a',
          { status: visible === undefined ? 'normal' : 'outdated', successorId: visible ?? null },
          { status: 'normal', expectedSuccessorId: expected },
          null,
          new Map(),
          (id) => id !== 'hidden',
        ),
      );
    } catch (e) {
      observe('解除', String(e));
    }
  },
  check: (_, trace, expected) => differs('解除', '案内を保つ', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '古い印の解除で新しい案内も消す',
      history: { enumerated: 'c/b' },
      law: '案内を保つ',
      corrupt: () => [{ checkpoint: '解除', value: null }],
    },
  ],
});
