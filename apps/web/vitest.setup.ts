import { ParseContext } from '@codemirror/language';

// jsdom は画面を並べないので、見える所まで送る関数を持たない。送ったかを確かめるテストは、自分で差し替える
if (typeof Element !== 'undefined') Element.prototype.scrollIntoView ??= () => {};

/**
 * エディターは、作るときと本文が変わるたびに構文を読み、20 ミリ秒で打ち切る。混んだ機械では途中までしか読めず、構文から決まる表示が
 * 出たり出なかったりするので、テストでは時間で打ち切らせない。長い本文を、開いたときに初めの 3,000 文字までで止めるのは本物のまま。
 * work は型に出ていない。なくなれば、エディターを使うテストがすべて例外で落ちるので気づける
 */
const parsing = ParseContext.prototype as unknown as {
  work: (until: number | (() => boolean), upto?: number) => boolean;
};
const { work } = parsing;
// このファイルはテストのファイルごとに走るが、モジュールはファイルの間で使い回すことがある（vitest.shared.ts）。重ねて包まない
if (work.name !== 'workWithoutDeadline') {
  parsing.work = function workWithoutDeadline(until, upto) {
    return work.call(this, typeof until === 'number' ? () => false : until, upto);
  };
}
