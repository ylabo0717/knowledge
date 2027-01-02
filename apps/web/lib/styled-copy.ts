/** 受け継がれる見た目 */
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
/** ブラウザーが自分の見た目を持たない要素。受け継ぐ値と、初めの値のままのものは書かなくてよい */
const BARE = 'div, span, p, li, section, tr';
/** 受け継がれない見た目と、その初めの値 */
const OWN = Object.entries({
  'background-color': /^rgba\(0, 0, 0, 0\)$/,
  'border-top': /^0px/,
  'border-right': /^0px/,
  'border-bottom': /^0px/,
  'border-left': /^0px/,
  'border-collapse': /^separate$/,
  'border-radius': /^0px$/,
  'min-width': /^(auto|0px)$/,
  display: /^inline$/,
  'flex-direction': /^row$/,
  gap: /^normal/,
  'text-decoration-line': /^none$/,
  'vertical-align': /^baseline$/,
  // 貼った先の既定の余白を打ち消すので、いつも書く
  margin: /^$/,
  padding: /^$/,
});

/** 動画や画像を写すだけで読みに行かないよう、画面に出ない文書の中で作る */
const inert = () => document.implementation.createHTMLDocument('');

/**
 * 選んだ所だけの写しに、いまの見た目を style で書いたもの。ブラウザーが作る書式つきの中身は読めないので、同じ形を作る。
 * 見えていないものと、押すためのボタンは写さない
 */
export function styledCopy(
  node: Node,
  range: Range,
  page: Document = inert(),
  outer: CSSStyleDeclaration | null = null,
): Node | null {
  if (node instanceof Text) {
    const end = node === range.endContainer ? range.endOffset : node.length;
    return page.createTextNode(
      node.data.slice(node === range.startContainer ? range.startOffset : 0, end),
    );
  }
  if (!(node instanceof Element) || node instanceof HTMLButtonElement) return null;
  const shown = getComputedStyle(node);
  // 数式は、見せるための細かい部品ではなく、数式として書いたもの（MathML）を写す
  const math = node.matches('.katex') && node.querySelector('math');
  if (math) return page.importNode(math, true);
  if (shown.display === 'none' || shown.opacity === '0' || shown.clipPath === 'inset(50%)')
    return null;
  if (node instanceof SVGElement) return paintedCopy(node, page);
  if (!(node instanceof HTMLElement)) return page.importNode(node, true);
  const copy = page.importNode(node, false);
  // ほかの所に貼っても開けるように、場所は省かずに書く
  if (node instanceof HTMLAnchorElement && node.href) copy.setAttribute('href', node.href);
  if (node instanceof HTMLImageElement) {
    copy.setAttribute('src', node.src);
    copy.removeAttribute('srcset');
    copy.style.width = shown.width;
  }
  if (node instanceof HTMLMediaElement && node.src) copy.setAttribute('src', node.src);
  if (node instanceof HTMLInputElement) copy.toggleAttribute('checked', node.checked);
  const bare = node.matches(BARE);
  for (const name of INHERITED) {
    const value = shown.getPropertyValue(name);
    if (!bare || value !== outer?.getPropertyValue(name)) copy.style.setProperty(name, value);
  }
  for (const [name, initial] of OWN) {
    const value = shown.getPropertyValue(name);
    if (!bare || !initial.test(value)) copy.style.setProperty(name, value);
  }
  // 閉じた折りたたみは、見えている題だけを写す
  const closed = node instanceof HTMLDetailsElement && !node.open;
  const children = closed ? node.querySelectorAll(':scope > summary') : node.childNodes;
  for (const child of children) {
    if (!range.intersectsNode(child)) continue;
    const copied = styledCopy(child, range, page, shown);
    if (copied) copy.append(copied);
  }
  return copy;
}

/** 図の写し。色は本文の CSS が付けているので、部品ごとに書く */
function paintedCopy(figure: SVGElement, page: Document): SVGElement {
  const copy = page.importNode(figure, true);
  const parts = copy.querySelectorAll<SVGElement>('*');
  for (const [index, part] of figure.querySelectorAll('*').entries()) {
    const shown = getComputedStyle(part);
    for (const name of ['fill', 'stroke', 'stroke-width', 'font-family', 'font-size'])
      parts[index]?.style.setProperty(name, shown.getPropertyValue(name));
  }
  copy.style.width = getComputedStyle(figure).width;
  return copy;
}
