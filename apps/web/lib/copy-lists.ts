/**
 * 本文の箇条書きを選んで写すときの、文字だけの貼り付けと、書式つきの貼り付けの中身。
 * ブラウザーは項目の記号と、チェックの済み・未済を文字に写さないので、区切りも残りの項目も分からなくなる。
 */

const ITEM = '.note-body li';

/** 項目の記号。Markdown と同じ書き方にし、書く画面へ貼っても箇条書きに戻るようにする */
function markOf(item: Element): string {
  const list = item.parentElement;
  const box = item.querySelector<HTMLInputElement>(
    ':scope > input[type="checkbox"], :scope > p:first-child > input[type="checkbox"]',
  );
  const bullet =
    list instanceof HTMLOListElement ? `${list.start + [...list.children].indexOf(item)}. ` : '- ';
  return box ? `${bullet}[${box.checked ? 'x' : ' '}] ` : bullet;
}

/** 親の項目の文字の頭にそろえる、行頭の空き */
function indentOf(item: Element): number {
  const parent = item.parentElement?.closest(ITEM);
  if (!parent) return 0;
  return indentOf(parent) + markOf(parent).indexOf(' ') + 1;
}

const filled = (range: Range) =>
  range.toString().trim() !== '' || range.cloneContents().querySelector('img, svg, video') !== null;

/** 項目の頭から選んでいるか。途中からだけの項目と、次の項目の頭で終わった選び方では、記号を付けない */
function startsIn(item: Element, selected: Range): boolean {
  if (!selected.intersectsNode(item)) return false;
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
  if (selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const common = range.commonAncestorContainer;
  const within = common instanceof Element ? common : common.parentElement;
  const around = within?.closest(ITEM);
  const items = [...(around ? [around] : []), ...(within?.querySelectorAll(ITEM) ?? [])].filter(
    (item) => startsIn(item, range),
  );
  if (!within || items.length < 2) return null;
  const html = styledCopy(around?.parentElement ?? within, range, null);
  const least = Math.min(...items.map(indentOf));
  // 項目のほかの文字（改行、表の区切り）はブラウザーの写し方のままにするため、記号を一瞬だけ本文に入れて、選んだ文字を読む
  const marks = items.map((item) => {
    const sign = ' '.repeat(indentOf(item) - least) + markOf(item);
    const head = headOf(item);
    const mark = document.createElement('span');
    mark.style.whiteSpace = 'pre';
    // チェックの後ろには、変換が空白を入れてある
    mark.textContent = /^\s/.test(head.textContent ?? '') ? sign.trimEnd() : sign;
    return { head, sign, mark };
  });
  let text = '';
  try {
    for (const { head, mark } of marks) head.prepend(mark);
    text = selection.toString();
    // 選び始めが項目の文字の頭なら、記号は選んだ範囲の外に入る
    const [first] = marks;
    if (first && !range.intersectsNode(first.mark)) text = first.sign + text.trimStart();
  } finally {
    for (const { mark } of marks) mark.remove();
  }
  return { text, html: html instanceof Element ? html.outerHTML : '' };
}

/** 項目の初めの文字のある要素。段落で始まる項目では、記号と文字の間で改行しないよう段落の中に入れる */
function headOf(item: Element): Element {
  const first = [...item.childNodes].find(
    (node) => node instanceof Element || node.textContent?.trim(),
  );
  return first instanceof HTMLParagraphElement ? first : item;
}

/** 親と違うときだけ書けばよい、受け継がれる見た目 */
const INHERITED = [
  'border-spacing',
  'color',
  'font-family',
  'font-size',
  'font-style',
  'font-weight',
  'line-height',
  'list-style-type',
  'text-align',
  'white-space',
];
/** 受け継がれない見た目と、書かなくてよい値 */
const OWN = Object.entries({
  'background-color': /^rgba\(0, 0, 0, 0\)$/,
  'border-top': /^0px/,
  'border-right': /^0px/,
  'border-bottom': /^0px/,
  'border-left': /^0px/,
  'border-collapse': /^separate$/,
  'border-radius': /^0px$/,
  'min-width': /^(auto|0px)$/,
  'text-decoration-line': /^none$/,
  'vertical-align': /^baseline$/,
  // 貼った先の既定の余白を打ち消すので、いつも書く
  margin: /^$/,
  padding: /^$/,
});

/**
 * 選んだ所だけの写しに、いまの見た目を style で書いたもの。ブラウザーが作る書式つきの中身は読めないので、同じ形を作る。
 * 見えていないものと、押すためのボタンは写さない
 */
function styledCopy(node: Node, range: Range, outer: CSSStyleDeclaration | null): Node | null {
  if (node instanceof Text) {
    const end = node === range.endContainer ? range.endOffset : node.length;
    return new Text(node.data.slice(node === range.startContainer ? range.startOffset : 0, end));
  }
  if (!(node instanceof Element) || node instanceof HTMLButtonElement) return null;
  const shown = getComputedStyle(node);
  // 数式は、見せるための細かい部品ではなく、数式として書いたもの（MathML）を写す
  const math = node.matches('.katex') && node.querySelector('math');
  if (math) return math.cloneNode(true);
  if (shown.display === 'none' || shown.opacity === '0' || shown.clipPath === 'inset(50%)')
    return null;
  if (node instanceof SVGElement) return paintedCopy(node);
  if (!(node instanceof HTMLElement)) return node.cloneNode(true);
  const copy = node.cloneNode(false) as HTMLElement;
  // ほかの所に貼っても開けるように、場所は省かずに書く
  if (node instanceof HTMLAnchorElement && node.href) copy.setAttribute('href', node.href);
  if (node instanceof HTMLImageElement) {
    copy.setAttribute('src', node.src);
    copy.style.width = shown.width;
  }
  if (node instanceof HTMLInputElement) copy.toggleAttribute('checked', node.checked);
  for (const name of INHERITED) {
    const value = shown.getPropertyValue(name);
    // 表は、貼った先によっては外の文字の色と大きさを受け継がない
    if (node instanceof HTMLTableElement || value !== outer?.getPropertyValue(name))
      copy.style.setProperty(name, value);
  }
  for (const [name, plain] of OWN) {
    const value = shown.getPropertyValue(name);
    if (!plain.test(value)) copy.style.setProperty(name, value);
  }
  for (const child of node.childNodes) {
    if (!range.intersectsNode(child)) continue;
    const copied = styledCopy(child, range, shown);
    if (copied) copy.append(copied);
  }
  return copy;
}

/** 図の写し。色は本文の CSS が付けているので、部品ごとに書く */
function paintedCopy(figure: SVGElement): SVGElement {
  const copy = figure.cloneNode(true) as SVGElement;
  const parts = copy.querySelectorAll<SVGElement>('*');
  for (const [index, part] of figure.querySelectorAll('*').entries()) {
    const shown = getComputedStyle(part);
    for (const name of ['fill', 'stroke', 'stroke-width', 'font-family', 'font-size'])
      parts[index]?.style.setProperty(name, shown.getPropertyValue(name));
  }
  copy.style.width = getComputedStyle(figure).width;
  return copy;
}
