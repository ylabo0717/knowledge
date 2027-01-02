import { styledCopy } from './styled-copy';

/**
 * 本文の箇条書きを選んで写すときの、文字だけの貼り付けと、書式つきの貼り付けの中身。
 * ブラウザーは項目の記号と、チェックの済み・未済を文字に写さないので、区切りも残りの項目も分からなくなる。
 */

/** 本文の箇条書きの項目。節の下に足す関連のノートの行は、画面でも記号のない一覧なので数えない */
const ITEM = '.note-body li:not(.section-relations > li)';

/** 項目の記号と、行頭の空き */
interface Sign {
  mark: string;
  indent: number;
}

/**
 * 項目の記号と空きを求める関数。前に求めた項目は覚えておく。Markdown と同じ書き方にし、書く画面へ貼っても箇条書きに戻るようにする。
 * 空きは、親の項目の文字の頭にそろえる
 */
function signer(): (item: Element) => Sign {
  const signs = new Map<Element, Sign>();
  const numbers = new Map<Element, number>();
  const signOf = (item: Element): Sign => {
    const known = signs.get(item);
    if (known) return known;
    const list = item.parentElement;
    if (list instanceof HTMLOListElement && !numbers.has(item))
      for (const [index, each] of [...list.children].entries())
        numbers.set(each, list.start + index);
    const number = numbers.get(item);
    const bullet = number === undefined ? '- ' : `${number}. `;
    const box = item.querySelector<HTMLInputElement>(
      ':scope > input[type="checkbox"], :scope > p:first-child > input[type="checkbox"]',
    );
    const parent = list?.closest(ITEM);
    const above = parent && signOf(parent);
    const sign = {
      // 読む人が自分用に付けたチェックも、見えているとおりに写す（画面と違うと、写した人が気づけない）
      mark: box ? `${bullet}[${box.checked ? 'x' : ' '}] ` : bullet,
      indent: above ? above.indent + above.mark.indexOf(' ') + 1 : 0,
    };
    signs.set(item, sign);
    return sign;
  };
  return signOf;
}

/** 一瞬だけ入れる記号の頭の目印。文字に使わないと決まっている符号。本文のコードに打ってあれば見分けられないので、ブラウザーに任せる */
const START = '\uFDD0';
/** 目印と、その前にブラウザーが足した空き（Firefox は、段ごとに 4 つの空きを足す） */
const MARKED = /[^\S\n]*\uFDD0/g;

const filled = (range: Range) =>
  range.toString().trim() !== '' || range.cloneContents().querySelector('img, svg, video') !== null;

/** 項目の頭から選んでいるか。途中からだけの項目と、次の項目の頭で終わった選び方では、記号を付けない */
function startsIn(item: Element, selected: Range): boolean {
  if (!selected.intersectsNode(item) || item.closest('details:not([open])')) return false;
  const inside = document.createRange();
  inside.selectNodeContents(item);
  if (selected.compareBoundaryPoints(Range.START_TO_START, inside) > 0) {
    const before = inside.cloneRange();
    before.setEnd(selected.startContainer, selected.startOffset);
    if (filled(before)) return false;
    inside.setStart(selected.startContainer, selected.startOffset);
  }
  if (selected.compareBoundaryPoints(Range.END_TO_END, inside) < 0)
    inside.setEnd(selected.endContainer, selected.endOffset);
  return filled(inside);
}

/**
 * 選んだ所に箇条書きの項目が 2 つ以上あれば、記号を付けた文字と、いまの見た目の HTML。なければ null（ブラウザーに任せる）。
 * 1 つの項目の中の語を写すときに、記号が付かないようにするため、項目 1 つでは何もしない
 */
export function copiedLists(selection: Selection): { text: string; html: string } | null {
  // Firefox では、離れた所をいくつも選べる
  if (selection.rangeCount !== 1 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (range.toString().includes(START)) return null;
  const common = range.commonAncestorContainer;
  const within = common instanceof Element ? common : common.parentElement;
  const around = within?.closest(ITEM);
  const items = [...(around ? [around] : []), ...(within?.querySelectorAll(ITEM) ?? [])].filter(
    (item) => startsIn(item, range),
  );
  // 入れ子だけが入った、自分の文字のない親は、項目の数に入れない
  const own = items.filter((item) => !/^[OU]L$/.test(firstOf(item)?.nodeName ?? ''));
  if (!within || own.length < 2) return null;
  const html = styledCopy(around?.parentElement ?? within, range);
  const signOf = signer();
  const least = items.reduce((min, item) => Math.min(min, signOf(item).indent), Infinity);
  // 項目のほかの文字（改行、表の区切り）はブラウザーの写し方のままにするため、記号を一瞬だけ本文に入れて、選んだ文字を読む
  const marks = items.map((item) => {
    const { mark: bullet, indent } = signOf(item);
    const sign = ' '.repeat(indent - least) + bullet;
    const head = headOf(item);
    const mark = document.createElement('span');
    mark.style.whiteSpace = 'pre';
    // チェックの後ろには、変換が空白を入れてある
    mark.textContent = START + (/^\s/.test(head.textContent ?? '') ? sign.trimEnd() : sign);
    return { head, sign, mark };
  });
  let text = '';
  try {
    for (const { head, mark } of marks) head.prepend(mark);
    text = selection.toString().replace(MARKED, '');
    // 選び始めが項目の文字の頭なら、その項目と、自分の文字のない親の記号は、選んだ範囲の外に入る
    const outside = marks.filter(({ mark }) => !range.intersectsNode(mark));
    if (outside.length > 0) {
      const parents = outside.slice(0, -1).map(({ sign }) => `${sign.trimEnd()}\n`);
      text = parents.join('') + outside.at(-1)?.sign + text.trimStart();
    }
  } finally {
    for (const { mark } of marks) mark.remove();
  }
  return { text, html: html instanceof Element ? html.outerHTML : '' };
}

/** 項目の初めの文字のある要素。段落で始まる項目では、記号と文字の間で改行しないよう段落の中に入れる */
function headOf(item: Element): Element {
  const first = firstOf(item);
  return first instanceof HTMLParagraphElement ? first : item;
}

/** 項目の初めの、空白でない中身 */
const firstOf = (item: Element) =>
  [...item.childNodes].find((node) => node instanceof Element || node.textContent?.trim());
