import { COMMENT_QUOTE_LIMITS } from '@knowledge/contract';
import type { NoteComment } from './api';
import { readingLine } from './toc';

/**
 * 読む画面の本文から選んだ文を、コメントに付ける引用（API の quote）にし、あとで本文の中の同じ文を探して見せる。
 * 選ぶときも探すときも、本文の文字は readBodyText で取り出す。画面が足した部品の文字を除き、段落の境を改行にそろえるので、
 * 描き方（折り返し・開いている折りたたみ・読む人ごとに違うカード）によらず、同じ本文からは同じ文字になる
 */

/** コメントが指す本文の文 */
export type CommentQuote = NonNullable<NoteComment['quote']>;

/** 前後の文字も含めた、選んだ文の文字 */
type QuoteText = Omit<CommentQuote, 'revision'>;

/**
 * 本文の文字として読まないもの。画面が足した部品（ボタン、カード、画像の代わりの文、題のない折りたたみの見出し、読み上げだけの文字）と、
 * 脚注の番号と戻るリンク、図
 */
const SKIPPED =
  'button, .section-relations, .link-check, .mention-name, svg, .mermaid, .mermaid-error, .note-card-slot, .file-link-meta, .file-card-slot, .file-embed-slot, .external-video-slot, .file-embed, .external-image-note, .unavailable-image, .details-untitled, [data-footnote-ref], [data-footnote-backref], .sr-only';

/** 前後で行を改める要素のうち、変換した HTML で隣に改行の文字がないことのあるもの。ほかの段落やリストは、改行の文字で分かる */
const BLOCKS = 'p, pre, div, figcaption, summary';

/** 本文の文字のひと続き。text の start から length 文字が、node の文字にあたる */
interface Run {
  node: Node;
  start: number;
  length: number;
  /** 途中で分けられないか。数式は TeX の原文を、外のサイトのリンクは URL を文字とするので、描いた文字の一部だけを指せない */
  whole: boolean;
}

/** 本文の文字と、それぞれの文字が本文のどこにあるか */
export function readBodyText(body: Element): { text: string; runs: Run[] } {
  const runs: Run[] = [];
  let text = '';
  // 行を改める所を通ったか。続く文字があるときに 1 つだけ改行を入れる
  let broken = false;
  const add = (node: Node, value: string, whole: boolean) => {
    if (value === '') return;
    if (broken && text !== '' && !text.endsWith('\n')) text += '\n';
    broken = false;
    runs.push({ node, start: text.length, length: value.length, whole });
    text += value;
  };
  const visit = (parent: Element, inCode: boolean) => {
    for (const child of parent.childNodes) {
      if (child instanceof Text) {
        // ブロックの間の改行。コードの中の空の行は、そのまま読む
        if (!inCode && child.data.includes('\n') && child.data.trim() === '') broken = true;
        else add(child, child.data, false);
      } else if (child instanceof Element && !child.matches(SKIPPED)) {
        if (child.matches('.katex')) {
          add(child, child.querySelector('annotation')?.textContent ?? '', true);
          continue;
        }
        // 行に URL だけを書いた外のサイトのリンク。カードで見せるかはリンク先と設定で変わるので、いつも書いてある URL を読む
        if (child.matches('.link-card-slot > a')) {
          add(child, child.getAttribute('href') ?? '', true);
          continue;
        }
        const block = child.matches(BLOCKS);
        if (block) broken = true;
        visit(child, inCode || child.matches('pre'));
        if (block) broken = true;
      }
    }
  };
  // 節の冒頭を読むときは、渡された要素自体が図のエラーやカードのこともある。
  if (!body.matches(SKIPPED)) visit(body, false);
  return { text, runs };
}

/** 本文の文字の start から end までの、描いた文字の範囲 */
function rangesOf(runs: readonly Run[], start: number, end: number): Range[] {
  return runs.flatMap((run) => {
    const from = Math.max(start - run.start, 0);
    const to = Math.min(end - run.start, run.length);
    if (from >= to) return [];
    const range = document.createRange();
    if (run.whole) {
      const drawn = run.node instanceof Element && run.node.querySelector('.katex-html');
      range.selectNodeContents(drawn || run.node);
    } else {
      range.setStart(run.node, from);
      range.setEnd(run.node, to);
    }
    return [range];
  });
}

function strikeRanges(runs: Run[], start: number, end: number) {
  const strikes: [number, number][] = [];
  for (const run of runs) {
    const from = Math.max(start, run.start);
    const to = Math.min(end, run.start + run.length);
    if (from >= to || !elementOf(run.node).closest('del')) continue;
    const last = strikes.at(-1);
    if (last && last[1] === from - start) last[1] = to - start;
    else strikes.push([from - start, to - start]);
  }
  return strikes;
}

/** 前後の文字の端で、絵文字などの 2 つ組の文字（サロゲートペア）が片方だけになっていれば落とす */
export const wholeChars = (text: string) => text.replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '');

/**
 * 選んだ範囲（range）のうち本文（body）の中の文と、描いた文字の範囲。前後の空白は選んだ文に含めない（API も除いて保存する）。
 * 本文の文字を選んでいないか、本文の外から外まで選んだ（ページをすべて選択した）なら null。
 * 長さの上限は見ない（呼ぶ側が COMMENT_QUOTE_LIMITS と比べる）
 */
export function passageIn(
  body: Element,
  range: Range,
): { quote: QuoteText; ranges: Range[] } | null {
  if (!body.contains(range.startContainer) && !body.contains(range.endContainer)) return null;
  const { text, runs } = readBodyText(body);
  let [start, end] = [text.length, 0];
  for (const run of runs) {
    if (!range.intersectsNode(run.node)) continue;
    const from = !run.whole && run.node === range.startContainer ? range.startOffset : 0;
    const to = !run.whole && run.node === range.endContainer ? range.endOffset : run.length;
    if (from >= to) continue;
    start = Math.min(start, run.start + from);
    end = Math.max(end, run.start + to);
  }
  const selected = text.slice(start, end);
  const exact = selected.trim();
  if (exact === '') return null;
  start += selected.length - selected.trimStart().length;
  return passageAt({ text, runs }, start, exact);
}

/** 本文の文字の start から始まる文（exact）を、選んだときと同じ形にする */
function passageAt({ text, runs }: ReturnType<typeof readBodyText>, start: number, exact: string) {
  const end = start + exact.length;
  const strikes = strikeRanges(runs, start, end);
  const { context } = COMMENT_QUOTE_LIMITS;
  return {
    quote: {
      exact,
      ...(text.indexOf(exact) !== text.lastIndexOf(exact) ? { start } : {}),
      strikes,
      prefix: wholeChars(text.slice(Math.max(start - context, 0), start)),
      suffix: wholeChars(text.slice(end, end + context)),
    },
    ranges: rangesOf(runs, start, end),
  };
}

/**
 * 同文を区別する位置は選んだ版か、旧本文がそのまま残ると確かめたときだけ使う。他の版で同じ文が一つに減っても、残ったのが選んだ文とは限らない。
 * 位置のない引用は、版が変わったら前後の文字まで一致する一つの文に限る。旧形式の同点も先頭を選ばない。
 */
export function findQuote(
  text: string,
  { exact, prefix, suffix, start }: QuoteText,
  sameRevision = true,
): number | null {
  const matches = (at: number) =>
    text.endsWith(prefix, at) && text.startsWith(suffix, at + exact.length);
  if (start !== undefined)
    return sameRevision && text.startsWith(exact, start) && matches(start) ? start : null;
  if (!sameRevision) {
    const at = text.indexOf(exact);
    return at !== -1 && at === text.lastIndexOf(exact) && matches(at) ? at : null;
  }
  let best: { at: number | null; matched: number } | null = null;
  for (let at = text.indexOf(exact); at !== -1; at = text.indexOf(exact, at + 1)) {
    let before = 0;
    while (before < prefix.length && prefix.at(-1 - before) === text[at - 1 - before]) before++;
    let after = 0;
    const end = at + exact.length;
    while (after < suffix.length && suffix[after] === text[end + after]) after++;
    if (best === null || before + after > best.matched) {
      best = { at, matched: before + after };
    } else if (before + after === best.matched) best.at = null;
  }
  return best?.at ?? null;
}

/**
 * 公開し直された本文（body）で、前の本文から選んだ文がいまある所。同じ文がいくつもあれば、前後の文字がいちばん近い所にし、決められなければ null。
 * 選んだほうが消えて、別の文の一部だけが残ったのかもしれないので、前か後ろの文字がそのまま残っている所に限る。
 * 選んだときに同じ文がほかになかったなら（repeated が false）、前後の段落が書き換わっただけの所も、すぐ前とすぐ後の 1 文字が同じなら同じ文とみなす
 */
export function findPassage(
  body: Element,
  {
    exact,
    prefix,
    suffix,
    repeated,
  }: Pick<CommentQuote, 'exact' | 'prefix' | 'suffix'> & { repeated: boolean },
): ReturnType<typeof passageIn> {
  const read = readBodyText(body);
  const at = findQuote(read.text, { exact, prefix, suffix, strikes: [] });
  if (at === null) return null;
  const kept =
    (prefix !== '' && read.text.endsWith(prefix, at)) ||
    (suffix !== '' && read.text.startsWith(suffix, at + exact.length));
  // 本文の端は、段落の境と同じに扱う
  const beside =
    (prefix.at(-1) ?? '\n') === (read.text[at - 1] ?? '\n') &&
    (suffix[0] ?? '\n') === (read.text[at + exact.length] ?? '\n');
  return kept || (beside && !repeated) ? passageAt(read, at, exact) : null;
}

/** 旧版の全文を照合する。同じ文字でも、節の見出しや取消線が変わった位置は引き継がない。 */
export function unchangedPrefix(original: Element, current: Element): string | null {
  const before = readBodyText(original);
  const after = readBodyText(current);
  const prefix = before.text.endsWith('\n') ? before.text : `${before.text}\n`;
  if (after.text.length <= before.text.length || !after.text.startsWith(prefix)) return null;
  const structure = (run: Run) => {
    const element = elementOf(run.node);
    const block = element.closest('h1,h2,h3,h4,h5,h6,p,th,td,li,pre,summary');
    return `${block?.tagName}/${!!element.closest('del')}`;
  };
  const unchanged = before.runs.every((run, index) => {
    const next = after.runs[index];
    return (
      next?.start === run.start && next.length === run.length && structure(run) === structure(next)
    );
  });
  return unchanged ? before.text : null;
}

/** 移った先の文を塗っておく時間 */
export const SHOWN_MS = 3_000;
/** 塗る文字に付ける名前（globals.css の ::highlight） */
const HIGHLIGHT = 'quoted-passage';
let clearing: ReturnType<typeof setTimeout> | undefined;

/**
 * 引用した文を本文（body）の中に探し、読む位置へ送って、少しの間だけ塗る。位置を一つに絞れないときは何もせず false。
 * 金額は取消線の有無で意味が変わるので、改訂後に取消線の範囲が変わったときも移動しない。旧形式では範囲が分からないので比べない。
 * 文字は CSS Custom Highlight API で塗り、本文の HTML を書き換えない。使えないブラウザーでは送るだけにする。
 * 読み上げとキーボードが続きから始まるよう、文を囲む要素にフォーカスを置く
 */
export function showQuote(
  body: Element,
  quote: QuoteText,
  sameRevision = true,
  appended = false,
): boolean {
  const { text, runs } = readBodyText(body);
  const at = findQuote(text, quote, sameRevision || appended);
  if (
    !sameRevision &&
    quote.strikes !== undefined &&
    at !== null &&
    JSON.stringify(strikeRanges(runs, at, at + quote.exact.length)) !==
      JSON.stringify(quote.strikes)
  )
    return false;
  const ranges = at === null ? [] : rangesOf(runs, at, at + quote.exact.length);
  const [first] = ranges;
  if (first === undefined) return false;
  for (const { startContainer } of ranges) openDetails(startContainer);

  const holder = elementOf(first.startContainer);
  scrollSideways(holder, first);
  const top = first.getBoundingClientRect().top;
  window.scrollBy(0, top - readingLine(0, window.innerHeight));
  const block = holder.closest<HTMLElement>('p, li, td, th, pre, summary, h1, h2, h3, h4, h5, h6');
  if (block && body.contains(block)) {
    // ふだんフォーカスを受けない要素なので、移った先として受けられるようにする（Tab で止まる所は増やさない）
    if (!block.hasAttribute('tabindex')) block.setAttribute('tabindex', '-1');
    block.focus({ preventScroll: true });
  }

  if (typeof Highlight === 'undefined' || !CSS.highlights) return true;
  CSS.highlights.set(HIGHLIGHT, new Highlight(...ranges));
  clearTimeout(clearing);
  clearing = setTimeout(() => CSS.highlights.delete(HIGHLIGHT), SHOWN_MS);
  return true;
}

const elementOf = (node: Node): Element =>
  node instanceof Element ? node : (node.parentElement ?? document.body);

/** node を囲む折りたたみを、すべて開く */
function openDetails(node: Node) {
  let closed = elementOf(node).closest<HTMLDetailsElement>('details:not([open])');
  while (closed) {
    closed.open = true;
    closed = closed.closest<HTMLDetailsElement>('details:not([open])');
  }
}

/** holder が横に送る領域（表・コード・数式）の中で、range の始めが隠れていれば、見える所まで送る */
function scrollSideways(holder: Element, range: Range) {
  const area = holder.closest('table, pre, .katex-display');
  if (area === null) return;
  const { left, right } = area.getBoundingClientRect();
  const start = range.getBoundingClientRect().left;
  if (start < left || start > right) area.scrollLeft += start - left - area.clientWidth / 3;
}

/** 引用した版の本文だけで節と列を照合する。前後が似ているだけの文には出典を補わない。 */
export function quoteContext(body: Element, quote: QuoteText) {
  const { text, runs } = readBodyText(body);
  const at = findQuote(text, quote, quote.start !== undefined);
  const unknown = { section: '', headers: [] };
  if (at === null) return unknown;
  const range = runs.filter(
    (run) => run.start < at + quote.exact.length && run.start + run.length > at,
  );
  const first = range[0];
  if (!first) return unknown;
  const heading = [...body.querySelectorAll('h1,h2,h3,h4,h5,h6')].findLast((h) =>
    Boolean(h.compareDocumentPosition(first.node) & Node.DOCUMENT_POSITION_FOLLOWING),
  );
  // 見出しの文を選んだときは、その見出しを引用の下で繰り返さない。
  const section =
    heading && !heading.contains(first.node) && !heading.querySelector('del')
      ? readBodyText(heading).text.trim()
      : '';
  const plain = { section, headers: [] };
  const row = elementOf(first.node).closest('tr');
  const table = row?.closest('table');
  const titles = table?.tHead?.rows;
  // 結合セルや複数の見出し行では、セルの添字が列番号とは限らない。
  if (
    !row ||
    !table ||
    !titles ||
    titles.length !== 1 ||
    table.querySelector('[rowspan],[colspan]')
  )
    return plain;
  const columns = titles[0]?.cells;
  if (row.cells.length !== columns?.length) return plain;
  const cells = new Set(range.map((run) => elementOf(run.node).closest('td')));
  const headers: string[] = [];
  const values: string[] = [];
  for (const cell of cells) {
    if (!cell || cell.parentElement !== row) return plain;
    const title = columns[cell.cellIndex];
    if (title?.tagName !== 'TH' || title.querySelector('del')) return plain;
    const label = readBodyText(title).text.trim();
    const value = readBodyText(cell).text;
    if (!label || value.includes('\n')) return plain;
    headers.push(label);
    values.push(value);
  }
  // 数字の一部だけを選んだ場合、それをセル全体の値のように見せない。
  return values.join('\n') === quote.exact ? { section, headers } : plain;
}
