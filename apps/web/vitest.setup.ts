import { ParseContext } from '@codemirror/language';

// jsdom は画面を並べないので、見える所まで送る関数を持たない。送ったかを確かめるテストは、自分で差し替える
if (typeof Element !== 'undefined') Element.prototype.scrollIntoView ??= () => {};
// 大きさが変わったことも知らせない
if (typeof window !== 'undefined') {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

/**
 * エディターは、作るときと本文が変わるたびに構文を読み、20 ミリ秒で打ち切る。混んだ機械では途中までしか読めず、構文から決まる表示が
 * 出たり出なかったりするので、テストではこの打ち切りだけをなくす。長い本文を、開いたときに初めの 3,000 文字までで止めるのと、
 * 製品のコードが自分で決めた時間で打ち切るの（lib/syntax-tree.ts）は、本物のまま。
 * work は型に出ていない。なくなるか、打ち切りの時間が変われば、vitest.setup.test.ts が落ちる
 */
const EDITOR_BUDGET = 20;
const parsing = ParseContext.prototype as unknown as {
  work: (until: number | (() => boolean), upto?: number) => boolean;
};
const { work } = parsing;
// このファイルはテストのファイルごとに走るが、モジュールはファイルの間で使い回すことがある（vitest.shared.ts）。重ねて包まない
if (work.name !== 'workWithoutEditorBudget') {
  parsing.work = function workWithoutEditorBudget(until, upto) {
    return work.call(this, until === EDITOR_BUDGET ? () => false : until, upto);
  };
}
