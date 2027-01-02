import { BLOCKS, splitLines } from './cell-lines';

/**
 * 貼り付けた HTML の木を、Markdown にする前に整える（lib/rich-markdown.ts が使う）。
 * 本文でないものを落とし、コピー元のソフトごとの書き方を、意味を持つふつうの要素に直す
 */

/** 中身ごと落とす要素。隠れたもの・動くもの・操作の部品 */
const DROPPED = [
  'script,style,noscript,template,title,wbr,svg,iframe,object,embed,audio,video,canvas',
  'select,textarea,dialog,input:not([type="checkbox"])',
  '[hidden],[aria-hidden="true"]',
  // Word の段落の終わりの印と、公開の変換が付ける脚注から本文へ戻るリンク
  'o\\:p,[data-footnote-backref]',
].join();

/** 隠すスタイル。mso-hide は Word の隠し文字 */
const HIDING = /(?:^|;)\s*(?:display:\s*none|visibility:\s*hidden|mso-hide:\s*all)/i;

const HEADINGS = 'h1,h2,h3,h4,h5,h6';

/** 文字の幅の広い文字（かな・漢字・全角の記号）。間の改行は、行の折り返しなので空白にしない */
const WIDE = '[\\u3000-\\u30ff\\u3400-\\u9fff\\uf900-\\ufaff\\uff00-\\uffef]';
const WRAPPED_WIDE = new RegExp(`(?<=${WIDE})[ \\t]*\\r?\\n[ \\t]*(?=${WIDE})`, 'g');

/** 要素の style の宣言。1 つの正規表現で全体を読むと、長い style で手間が長さの 2 乗になるので、分けてから調べる */
const declarations = (element: Element) => (element.getAttribute('style') ?? '').split(';');

/** 要素を外し、中身だけを残す */
const unwrap = (element: Element) => element.replaceWith(...element.childNodes);

/** 要素の名前だけを替える */
function rename(element: Element, name: string): void {
  const renamed = element.ownerDocument.createElement(name);
  renamed.append(...element.childNodes);
  element.replaceWith(renamed);
}

/** 名前が name で、中身が content の要素 */
function create(document: Document, name: string, ...content: (Node | string)[]): HTMLElement {
  const element = document.createElement(name);
  element.append(...content);
  return element;
}

/**
 * リンクと画像の行き先。http(s) と mailto だけを通し、このサービスのノートとファイルは、オリジンを除いた相対の形にする。
 * 相対の URL はコピー元のもので、行き先が分からないので通さない（ブラウザーはコピーするときに絶対の URL にする）
 */
function destination(value: string | null, origin: string): string | null {
  if (value === null || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) return null;
  if (url.origin === origin && /^\/(?:files|notes)\//.test(url.pathname)) {
    return url.pathname + url.search + url.hash;
  }
  // 書いたままの URL を残す。空白や日本語があれば、逃がした形にする
  const href = /^[\x21-\x7e]+$/.test(value) ? value : url.href;
  // | は表の区切り、\ は逃がす印と読まれる
  return href.replace(/[|\\]/g, encodeURIComponent);
}

/** 言語を書いたコードブロック */
function codeBlock(document: Document, language: string, source: string): HTMLElement {
  const code = create(document, 'code', source);
  code.className = `language-${language}`;
  return create(document, 'pre', code);
}

/**
 * 数式と図を、書いたままの記述に戻す。TeX を持たない数式は文字にする。独立した数式は ```math のコードブロックに、文の中の数式は
 * tex-math という要素（rich-markdown.ts が $…$ にする）にする
 */
function restoreSources(body: HTMLElement): void {
  const { ownerDocument: document } = body;
  for (const math of body.querySelectorAll('math')) {
    // このサービスの数式は data-source に持つ。annotation は、コピーで落とさないブラウザーと、ほかのサイトの KaTeX の数式のために見る
    const tex =
      math.getAttribute('data-source') ??
      math.querySelector('annotation[encoding="application/x-tex"]')?.textContent.trim();
    const display = math.closest('.katex-display');
    const container = display ?? math.closest('.katex') ?? math;
    if (tex === undefined) container.replaceWith(math.textContent);
    else if (display !== null && display.closest(`p,td,th,${HEADINGS}`) === null) {
      container.replaceWith(codeBlock(document, 'math', tex));
    } else container.replaceWith(create(document, 'tex-math', tex));
  }
  // Markdown の木に変える道具は、隣り合う数式とコードを 1 つにまとめるので、空白で離す
  const between = document.createRange();
  const inline = [...body.querySelectorAll('tex-math, :is(code, kbd, samp, tt, var):not(pre *)')];
  inline.forEach((node, index) => {
    const next = inline[index + 1];
    if (next === undefined || ![node, next].some((one) => one.localName === 'tex-math')) return;
    between.setStartAfter(node);
    between.setEndBefore(next);
    if (between.toString() === '') node.after(' ');
  });
  for (const diagram of body.querySelectorAll<HTMLElement>('.mermaid[data-source]')) {
    diagram.replaceWith(codeBlock(document, 'mermaid', diagram.dataset.source ?? ''));
  }
}

/** このサービスの本文のカードと埋め込み。ノートと外部の動画は URL だけの行（動画の名前は title）に、ファイルは名前のリンクに、画像の書き方で本文の中に表示したもの（data-src を持つ）は画像の書き方に戻す（どれも公開すると同じ見た目になる） */
function restoreCards(body: HTMLElement, origin: string): void {
  const link = (href: string, text: string) => {
    const a = create(body.ownerDocument, 'a', text);
    a.setAttribute('href', href);
    return a;
  };
  /** カードは塊なので、並びの中では段落にする。リンクだけを置くと、続けて並んだカードが 1 つの段落につながり、公開してもカードや動画にならない */
  const restore = (card: Element, a: HTMLElement) =>
    card.replaceWith(
      card.parentElement?.childElementCount === 1 ? a : create(body.ownerDocument, 'p', a),
    );
  // 読む画面が @ユーザー名 に添えた、いまの表示名（mention-names.ts）。写した先に残すと、名前を変えても古いままになる
  for (const name of body.querySelectorAll('.mention-name')) name.remove();
  for (const card of body.querySelectorAll('a.note-card, a.link-card, .external-video')) {
    const href = card.getAttribute('href') ?? card.querySelector('a')?.getAttribute('href');
    // 名前の途中で選び終えると、リンクは入らない。選んだ文字を残す
    if (href == null) continue;
    const a = link(href, href);
    // 動画の名前は、公開の変換がリンクの title から読む（packages/markdown の rehypeBareLinkSlots）
    const name = card.querySelector('.embed-name')?.textContent;
    if (name !== undefined) a.title = name.replace(/\s+/g, ' ');
    restore(card, a);
  }
  for (const anchor of body.querySelectorAll('a[data-file-href]')) {
    const href = anchor.getAttribute('data-file-href');
    if (!href?.startsWith('/files/')) continue;
    anchor.querySelector('.file-link-meta')?.remove();
    anchor.setAttribute('href', origin + href);
  }
  for (const card of body.querySelectorAll('a.file-card, .file-embed')) {
    const name = card.querySelector('.file-card-name, .embed-name')?.textContent;
    const href = card.getAttribute('href') ?? card.querySelector('a')?.getAttribute('href');
    const id = /\/(?:files|attachments)\/([0-9a-f-]{36})/.exec(href ?? '')?.[1];
    if (name === undefined || id === undefined) continue;
    const url = `${origin}/files/${id}/${encodeURIComponent(name)}`;
    const label = card.querySelector('.file-card-label, .embed-label')?.textContent ?? name;
    if (card.hasAttribute('data-src')) {
      const image = create(body.ownerDocument, 'img');
      image.setAttribute('src', url);
      image.setAttribute('alt', label);
      card.replaceWith(create(body.ownerDocument, 'p', image));
    } else restore(card, link(url, label));
  }
  // ファイル名の付いたコードブロック（```ts:src/app.ts）。名前は言語のあとに戻す（rich-markdown.ts が読む）
  for (const filename of body.querySelectorAll('.code-block > .code-filename')) {
    filename.parentElement
      ?.querySelector('pre')
      ?.setAttribute('data-filename', filename.textContent);
    filename.remove();
  }
}

/** Word の番号の印。1. や (a) や ① など。ほかの文字（·・l・Ø など）は箇条書きの印 */
const ORDERED_MARK = /^(?:[(（]?[0-9０-９A-Za-zＡ-Ｚａ-ｚ一-龠ア-ン]{1,5}[.．)）、]|[①-⑳])$/;

/** Word の箇条書き。印の文字を持つ段落を、mso-list の level の深さのリストに直す。見出しは段落の書式の名前で見分ける */
function restoreWord(body: HTMLElement): void {
  const { ownerDocument: document } = body;
  for (const heading of body.querySelectorAll('p[class^="MsoHeading"]')) {
    rename(heading, `h${/^MsoHeading([1-6])/.exec(heading.className)?.[1] ?? 6}`);
  }
  /** いま続いているリスト。外側から順に並べる */
  let open: HTMLElement[] = [];
  for (const item of body.querySelectorAll('p[style*="mso-list"]')) {
    const place = declarations(item).find((style) => /^\s*mso-list:/.test(style)) ?? '';
    const level = /^.*\blevel(\d)/s.exec(place)?.[1];
    if (level === undefined) continue;
    const mark = [...item.querySelectorAll('span[style*="mso-list"]')].find((span) =>
      /mso-list:\s*Ignore/i.test(span.getAttribute('style') ?? ''),
    );
    const label = mark?.textContent.replace(/\s/g, '') ?? '';
    mark?.remove();
    const name = ORDERED_MARK.test(label) ? 'ol' : 'ul';
    if (item.previousElementSibling !== open[0]) open = [];
    const depth = Math.min(Number(level), open.length + 1);
    open.length = Math.min(open.length, depth);
    let list = open[depth - 1];
    if (list?.localName !== name) {
      list = create(document, name);
      const start = Number.parseInt(label.normalize('NFKC').replace(/^\(/, ''), 10);
      if (start > 1) list.setAttribute('start', String(start));
      const parent = open[depth - 2]?.lastElementChild;
      if (parent) parent.append(list);
      else item.before(list);
      open[depth - 1] = list;
    }
    list.append(create(document, 'li', item));
  }
}

/** Google ドキュメントの span のスタイルと、付ける要素。見出しの文字は初めから太いので、見出しの中では見ない */
const SPAN_STYLES: readonly (readonly [RegExp, string])[] = [
  [/font-weight:\s*(?:bold|[6-9]00)/i, 'strong'],
  [/font-style:\s*italic/i, 'em'],
  [/^\s*text-decoration[^:]*:.*line-through/is, 'del'],
];

/**
 * Google ドキュメントの、span のスタイルだけで表す書式。ほかのコピー元では、ブラウザーが計算済みのスタイル（見出しの文字の太さなど）を
 * 書式のない文字にも付けるので、スタイルは見ない
 */
function restoreSpanStyles(body: HTMLElement): void {
  if (body.querySelector('[id^="docs-internal-guid"]') === null) return;
  for (const span of body.querySelectorAll('span[style]')) {
    if (span.closest(HEADINGS) !== null) continue;
    const styles = declarations(span);
    for (const [pattern, name] of SPAN_STYLES) {
      if (styles.some((style) => pattern.test(style)))
        span.replaceChildren(create(body.ownerDocument, name, ...span.childNodes));
    }
  }
}

/**
 * 段落などの塊をまとめて囲む太字など（メールで何行も選んで付けたもの）を、中の文字ごとに付け直す。塊を囲んだままだと、Markdown の木に
 * 変える道具が、囲んだ塊を 1 つの行につなげる
 */
function settleWrappers(body: HTMLElement): void {
  for (const wrapper of body.querySelectorAll('b,strong,i,em,s,del,strike,mark')) {
    if (wrapper.querySelector(`${BLOCKS},table`) === null) continue;
    const texts = body.ownerDocument.createTreeWalker(wrapper, NodeFilter.SHOW_TEXT);
    const shown: ChildNode[] = [];
    while (texts.nextNode()) {
      const text = texts.currentNode as Text;
      const parent = text.parentElement;
      // 同じ書式を重ねて囲んだものは、1 度だけ付ける
      const formatted = parent?.closest(wrapper.localName) !== wrapper;
      if (text.data.trim() !== '' && !formatted && parent?.closest('pre') == null) shown.push(text);
    }
    for (const text of shown) {
      const format = create(body.ownerDocument, wrapper.localName);
      text.replaceWith(format);
      format.append(text);
    }
    unwrap(wrapper);
  }
}

/** リンク。行き先を決め、通さないものは文字だけにする。見出しの中の、その見出しへのリンクは落とすか、文字だけにする */
function settleLinks(body: HTMLElement, origin: string): void {
  for (const link of body.querySelectorAll('a')) {
    const value = link.getAttribute('href');
    const href = destination(value, origin);
    const heading = link.closest(HEADINGS);
    const hash = value !== null && URL.canParse(value) ? new URL(value).hash : '';
    if (heading !== null && hash !== '' && !/[\p{L}\p{N}]/u.test(link.textContent)) {
      link.remove();
    } else if (
      href === null ||
      (heading !== null && hash !== '' && new URL(`#${heading.id}`, origin).hash === hash)
    ) {
      unwrap(link);
    } else {
      // URL をそのまま書いたリンクは、公開するとノートのカードになるので、相対の形にせずに残す
      const bare = link.textContent.trim() === value && /^[^\s|\\<>]+$/.test(value);
      link.setAttribute('href', bare ? value : href);
    }
  }
}

/** 画像。このサービスのファイルだけを残し、外の画像は CSP で表示できないので、説明を文字にしたリンクにする */
function settleImages(body: HTMLElement, origin: string): void {
  for (const image of body.querySelectorAll('img')) {
    const src = destination(image.getAttribute('src'), origin);
    const alt = image.getAttribute('alt')?.trim() ?? '';
    if (src?.startsWith('/files/')) {
      image.setAttribute('src', src);
      image.removeAttribute('title');
    } else if (src === null || alt === '') {
      image.remove();
    } else if (image.closest('a') !== null) {
      image.replaceWith(alt);
    } else {
      const link = create(body.ownerDocument, 'a', alt);
      link.setAttribute('href', src);
      image.replaceWith(link);
    }
  }
}

/** リストの、li のすぐ下にない入れ子を直前の項目に入れ（Google ドキュメント）、段落 1 つだけの項目は段落を外して詰める */
function settleLists(body: HTMLElement): void {
  for (const nested of body.querySelectorAll('ul > ul, ul > ol, ol > ul, ol > ol')) {
    const item = nested.previousElementSibling;
    if (item?.localName === 'li') item.append(nested);
  }
  for (const item of body.querySelectorAll('li')) {
    const paragraphs = [...item.children].filter((child) => child.localName === 'p');
    if (paragraphs.length === 1) paragraphs.forEach(unwrap);
  }
}

/** 貼り付け 1 回で書く表のセルの数の上限（すべての表の合計）。結合したセルは空のセルで埋めるので、要素の数より大きくふくらむ */
const TABLE_MAX_CELLS = 20_000;

/** 結合したセルを広げ、短い行の後ろを空のセルで埋めたときの、セルの数 */
function gridSize(rows: readonly HTMLTableRowElement[]): number {
  /** 前の行との、セルの数の差 */
  const changes = new Array<number>(rows.length + 1).fill(0);
  rows.forEach((row, index) => {
    for (const { colSpan, rowSpan } of row.cells) {
      const end = Math.min(index + Math.max(rowSpan, 1), rows.length);
      changes[index] = (changes[index] ?? 0) + colSpan;
      changes[end] = (changes[end] ?? 0) - colSpan;
    }
  });
  let width = 0;
  let columns = 0;
  for (const change of changes) {
    width += change;
    columns = Math.max(columns, width);
  }
  return rows.length * columns;
}

/**
 * 表。割り付けに使った表（表・見出し・コードブロックを含む）と、2 行 2 列に満たない表、大きすぎる表は、セルの中身を並べる。
 * 見出しの行がなければ、「表にする」の案内（lib/paste-commands.ts）の初めの選び方と同じく、1 行目を見出しにする
 */
function settleTables(body: HTMLElement): void {
  const { ownerDocument: document } = body;
  let left = TABLE_MAX_CELLS;
  for (const table of body.querySelectorAll('table')) {
    const rows = [...table.rows];
    const small = rows.length < 2 || rows.every((row) => row.cells.length < 2);
    const size = gridSize(rows);
    if (small || size > left || table.querySelector(`table,pre,${HEADINGS}`) !== null) {
      const cells = rows.flatMap((row) => [...row.cells]);
      table.replaceWith(...cells.map((cell) => create(document, 'div', ...cell.childNodes)));
      continue;
    }
    left -= size;
    if (table.caption !== null) {
      splitLines(table.caption);
      table.before(create(document, 'p', ...table.caption.childNodes));
    }
    if (table.querySelector('thead') === null && rows[0]?.querySelector('th') === null) {
      table.createTHead().append(rows[0]);
    }
    for (const cell of rows.flatMap((row) => [...row.cells])) splitLines(cell);
  }
}

/** 文字。改行しない空白をふつうの空白にし、コードのほかでは、かなと漢字の間の折り返しの改行を除く */
function settleText(body: HTMLElement): void {
  const texts = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const text = texts.currentNode as Text;
    const value = text.data.replace(/\u00a0/g, ' ');
    text.data =
      text.parentElement?.closest('pre') == null ? value.replace(WRAPPED_WIDE, '') : value;
  }
}

/** 貼り付けた HTML の body を整える。origin はこのサービスのオリジン */
export function settleHtml(body: HTMLElement, origin: string): void {
  restoreSources(body);
  // コピー元のリンクの題は残さない。restoreCards が付ける動画の名前だけを書き出す
  for (const link of body.querySelectorAll('a[title]')) link.removeAttribute('title');
  restoreCards(body, origin);
  // 見出しの文字を持つボタン（開け閉めする見出し）は、文字を残す
  for (const button of body.querySelectorAll('button')) {
    if (button.closest(HEADINGS) === null) button.remove();
  }
  for (const element of body.querySelectorAll(DROPPED)) element.remove();
  for (const element of body.querySelectorAll('[style]')) {
    if (HIDING.test(element.getAttribute('style') ?? '')) element.remove();
  }
  // app/styles.ts の searchMark が付けた検索の一致は、書いた人の強調ではないので文字だけを残す。
  for (const hit of body.querySelectorAll('mark.search-match')) unwrap(hit);
  restoreWord(body);
  restoreSpanStyles(body);
  // Google ドキュメントは、全体を太字でない b で包む
  for (const bold of body.querySelectorAll('b[style],strong[style]')) {
    if (/font-weight:\s*(?:normal|[1-4]00)/i.test(bold.getAttribute('style') ?? '')) unwrap(bold);
  }
  settleWrappers(body);
  settleLinks(body, origin);
  settleImages(body, origin);
  settleLists(body);
  for (const heading of body.querySelectorAll(HEADINGS)) splitLines(heading);
  settleTables(body);
  settleText(body);
}
