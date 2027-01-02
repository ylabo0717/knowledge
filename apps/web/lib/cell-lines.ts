/**
 * 1 行にしか書けない所（表のセルと見出し）に貼る HTML の、行の分かれ目を改行（br）にそろえる。
 * 段落や箇条書きの項目は、塊の要素であるだけで行が分かれるので、要素を外して文字だけを取り出すと、隣の行とつながる。
 * 表の文字を読む変換（lib/text-paste.ts）と、書式つきの変換（lib/rich-html.ts）の両方が使う
 */

/** 前後の文字と行が分かれる要素 */
export const BLOCKS =
  'address,article,aside,blockquote,center,dd,details,div,dl,dt,fieldset,figcaption,figure,footer,form,h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,p,pre,section,summary,ul';

/** 行を分ける要素が HTML にあるか。大きな表を毎回読まなくてよいよう、木にする前に文字で見分ける */
export const SPLITS_LINES = new RegExp(`<(?:${BLOCKS.replaceAll(',', '|')})\\b`, 'i');

/** 文字の幅の広い文字（かな・漢字・全角の記号）。間の改行は、行の折り返しなので空白にしない */
const WIDE = '[\\u3000-\\u30ff\\u3400-\\u9fff\\uf900-\\ufaff\\uff00-\\uffef]';
const WRAPPED_WIDE = new RegExp(`(?<=${WIDE})[ \\t]*\\r?\\n[ \\t]*(?=${WIDE})`, 'g');

/** 文字から、かなと漢字の間の折り返しの改行を除く */
export const unwrapText = (text: string) => text.replace(WRAPPED_WIDE, '');

/** 要素を外し、中身だけを残す。中身の数に上限がない（行数の多いコード）ので、引数に並べずに 1 つずつ移す */
export function unwrap(element: Element): void {
  while (element.firstChild) element.before(element.firstChild);
  element.remove();
}

/** 中の文字の節。木を直しながらたどれるよう、先に一覧にする */
export function textNodes(root: Element): Text[] {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  return nodes;
}

/** 何行ものコードなど、文字の中の改行で行が分かれる所を br にする。書式つきの変換では、コードのある表はコードブロックにするので使わない */
export function splitCode(root: Element): void {
  for (const text of [...root.querySelectorAll('pre')].flatMap(textNodes)) {
    const lines = text.data.split(/\r?\n/);
    text.data = lines.pop() ?? '';
    for (const line of lines) text.before(line, root.ownerDocument.createElement('br'));
  }
}

/** 塊の要素を外し、画面で行が分かれていた所に br を入れる。中身のない塊は、画面と同じく行にしない */
export function splitLines(root: Element): void {
  const { ownerDocument: document } = root;
  const blocks: Element[] = [];
  /** いまの行の、最後に見えるもの。行の初めでは null */
  let last: Node | null = null;
  /** last のあとで、塊が始まったか終わったか */
  let ended = false;
  /** 見えるものを行に置く。next は、そのあとの last */
  const place = (node: ChildNode, next: Node | null) => {
    if (last !== null && ended) {
      // 太字などの初めで行を分けると、記号の内側に改行が入るので、外側に入れる
      let at = node;
      for (let up = at.parentElement; up && !up.contains(last); up = up.parentElement) at = up;
      at.before(document.createElement('br'));
    }
    last = next;
    ended = false;
  };
  const visit = (parent: Element) => {
    for (const node of [...parent.childNodes]) {
      if (node instanceof Text) {
        // 改行しない空白（&nbsp;）は、空いた行を作る
        if (/[^ \t\r\n\f]/.test(node.data)) place(node, node);
      } else if (node instanceof Element) {
        const block = node.matches(BLOCKS);
        if (block) {
          blocks.push(node);
          ended = true;
        }
        if (node.localName === 'br') place(node, null);
        else if (node.matches('img,input')) place(node, node);
        else visit(node);
        if (block) ended = true;
      }
    }
  };
  visit(root);
  for (const block of blocks) unwrap(block);
}
