import {
  attachmentLabel,
  decodedFilename,
  externalVideo,
  FILE_PATH,
  linkedNoteId,
  MAIL_VISIT_MARK,
  MENTION_HANDLE,
  MENTION_REF,
  NOTE_ID,
  NOTE_NUMBER_DIGITS,
  NOTE_NUMBER_REF,
  NOTE_PATH,
  WIKILINK_TITLE,
} from '@knowledge/contract';
import type { Element, ElementContent, Root as HastRoot } from 'hast';
import { fromHtml } from 'hast-util-from-html';
import { all } from 'lowlight';
import type {
  Code,
  Definition,
  Link,
  LinkReference,
  Root as MdastRoot,
  Paragraph,
  Parent,
  PhrasingContent,
  RootContent,
  Text,
} from 'mdast';
import { decodeString } from 'micromark-util-decode-string';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import rehypeSanitize, { defaultSchema, type Options as SanitizeSchema } from 'rehype-sanitize';
import rehypeStringify from 'rehype-stringify';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { type Processor, unified } from 'unified';
import { SKIP, visit } from 'unist-util-visit';
import { remarkBareUrls, sourceLength } from './bare-url.ts';
import { remarkCjkEmphasis, STRIKETHROUGH } from './cjk-emphasis.ts';
import { remarkContainerBlock } from './container-block.ts';
import { remarkEscapedMarks, remarkRestoreMarks } from './escaped-marks.ts';
import { remarkMathText } from './math-text.ts';
import { rehypeMermaid } from './mermaid.ts';
import { paragraphsIn, remarkKeepChildren, type ShownPart, type TextBlock } from './text-blocks.ts';
import { remarkWikiLinkSyntax, titleOf, type WikiLink } from './wiki-link.ts';

/**
 * ノートの Markdown を HTML に変換し、リンク・見出しを取り出す。
 * 閲覧時ではなく公開時に API 側で実行し、結果を DB に保存する前提。
 */

export interface RenderOptions {
  /** [[タイトル]] をノート ID に解決する。未作成なら undefined、文字だけにする場合はその理由 */
  resolveTitle?: (title: string) => string | { reason: 'ambiguous' | 'unavailable' } | undefined;
  /**
   * HTML の id（見出し・脚注・図）と、それを指すページの中のリンク（href="#…"）と読み上げの結び付けの前に付ける文字。
   * 1 つのページにほかの本文と並べる HTML（コメント）で、id を重ねないために使う。HTML だけに付け、headings と linkContexts のアンカーには付けない
   */
  idPrefix?: string;
  /** #番号 をノート ID に解決する。見つからなければ undefined（リンクにしない） */
  resolveNumber?: (number: number) => string | undefined;
  /** @ユーザー名 を、小文字にしたユーザー名でその人の ID に解決する。見つからなければ undefined（リンクにしない） */
  resolveMention?: (handle: string) => string | undefined;
  /** 本文に書いた添付ファイルを、ID で引く。分からなければ undefined（画像に縦横を書かず、画像かどうかは名前で決める） */
  resolveFile?: (attachmentId: string) => BodyFile | undefined;
}

/** 本文に書いた添付ファイルについて、変換に要ること */
export interface BodyFile {
  /** 画像と図は image、ほかは file */
  kind: 'image' | 'file';
  /** 画像の縦横（ピクセル）。画像でないか、分からなければ null */
  imageSize: { width: number; height: number } | null;
  /** 小さくした写真（URL に ?variant=small を付けたもの）の幅。なければ null か省く */
  smallWidth?: number | null;
}

export interface Heading {
  depth: number;
  text: string;
  anchor: string;
  /** 原文で見出しが始まる位置（文字列の添字）。見出しの節を原文から切り出すのに使う */
  offset: number;
}

/**
 * 本文の内部リンク。[[タイトル]] は題でノートを指し、#番号 はノートの通し番号で指し、行き先がこのサービスのノートの URL（/notes/{ID}）のリンク
 * （[表示名](/notes/{ID})、URL だけのリンク、参照のリンク）は ID でノートを指す
 */
export type LinkRef =
  | { kind: 'title'; title: string }
  | { kind: 'number'; number: number }
  | { kind: 'id'; id: string };

/** 本文の中の内部リンクのまわり。バックリンクに、リンク元のどこでどう参照しているかを添えるのに使う */
export interface LinkContext {
  /** リンクのある節の見出し（リンクより前にある最上位の見出しのうち、最後のもの）。最初の見出しより前か、見出しに文字がなければ null */
  heading: { text: string; anchor: string } | null;
  /**
   * リンクを含む一文の平文。リンクだけの行（関連のリスト、ノートのカード）と見出しの中のリンクは、リンクの文字と見出しのほかに
   * 伝えることがないので空。長ければリンクのまわりを CONTEXT_LENGTH 文字に切る
   */
  sentence: string;
}

/** 本文で呼んだ人（@ユーザー名 を解決したもの） */
export interface Mention {
  userId: string;
  /** その人を最初に呼んだ所の一文（LinkContext の sentence と同じ決まり）。その人を呼ぶだけの行と、見出しの中では空 */
  sentence: string;
}

export interface RenderResult {
  html: string;
  /**
   * 本文の内部リンク（重複なし。[[タイトル]] を出現順に、続けて #番号 を出現順に、続けて ID のリンクを出現順に）。コードの中は含めない。
   * [[タイトル]] は前後の空白を除き、空白だけの [[ ]] は含めない。[[タイトル]] を解決したリンクは題のリンクとしてだけ数える
   */
  links: LinkRef[];
  /** 原文の最上位に書いた見出し（原文の順）。引用・リスト・脚注の定義の中の見出しと、脚注の見出しのように変換で足したものは含めない */
  headings: Heading[];
  /**
   * 本文の書き出しの平文（内部リンクの下見に出す）。見出し・コードと数式のブロック・画像・ノートとファイルのカード・埋め込み・脚注を除き、
   * 空白をつめて CONTEXT_LENGTH 文字まで
   */
  excerpt: string;
  /**
   * HTML のノートへのリンク（[[タイトル]] を解決したものと、行き先がノートの URL のもの）のリンク先 ID ごとに、
   * 本文で最初に出てくるリンクのまわり。リンク先の ID が決まらなかった ID のリンクも含む（使う側が解決したものだけを使う）
   */
  linkContexts: Map<string, LinkContext>;
  /** 本文で呼んだ人（重複なし、出現順）。ノートへのリンクではないので、links と linkContexts には入れない */
  mentions: Mention[];
}

/**
 * 原文の中の [[タイトル]]。変換では、逃がし（\[）やコードのあとの [ からも読み始めるので、重なるものもすべて拾う。
 * 変換の前に探すだけなので、多めでよい
 */
const WIKILINK_IN_TEXT = new RegExp(String.raw`(?=(\[\[${WIKILINK_TITLE}\]\]))\[`, 'g');

/** 番号だけのリンクの行き先（[文章](12) と、参照の形の [r]: 12） */
const NOTE_NUMBER_URL = new RegExp(`^(${NOTE_NUMBER_DIGITS})$`);

/**
 * 原文の中の、行き先が番号だけのリンク（](12)・]( 12 "題")・](< 12 >)）と参照の形の行き先（]: 12・]: <12>）。
 * 引用の中で行き先を次の行に書くと、あいだに次の行の引用の印（>）が入るので、それも越える。変換の前に探すだけなので、多めでよい。
 * 空白は < の前と後ろのどちらに合うかが 1 つに決まる形にする（空白が長いと照合が 2 乗にならないように）
 */
const NOTE_NUMBER_URL_IN_TEXT = new RegExp(
  String.raw`\](?:\(|:)[\s>]*(?:<\s*)?(${NOTE_NUMBER_DIGITS})(?=[\s)>]|$)`,
  'gm',
);

/**
 * 原文の中の #番号。NOTE_NUMBER_REF の前後の境目は見ない。変換では強調・自動リンクなどの区切りのあとの文字の頭から読むので
 * （__a__#5・a@example.com#5・_#5_）、原文の前後の文字では決められないため。変換の前に探すだけなので、多めでよい
 */
const NOTE_NUMBER_REF_IN_TEXT = new RegExp(`#(${NOTE_NUMBER_DIGITS})`, 'g');

/** 原文の中のノートの URL のパス（/notes/{ID}）。続きのあるパスも含む（変換の前に探すだけなので、多めでよい） */
const NOTE_PATH_IN_TEXT = new RegExp(`/notes/(${NOTE_ID})`, 'g');

/**
 * 本文の内部リンク（renderNote の links と同じく逃がしと文字参照を解き、重複なし。題のリンク、番号（#番号 と [文章](12)）、ID のリンクの順に、それぞれ出現順に）。
 * 変換の前にリンク先のノートを探すのに使う。本文を解析せずに探すので、コードの中やリンクでない所に書いたものも含む
 * （renderNote の links より多いことがある）
 */
export function linkRefsIn(markdown: string): LinkRef[] {
  // 変換では逃がし（\\_）と文字参照（&amp;）を解いた文字列から題と URL を取るので、原文から取るものも同じく解く
  const titles = [...markdown.matchAll(WIKILINK_IN_TEXT)].map((m) => titleOf(m[1] ?? ''));
  // #番号 と [文章](12) の番号は、題と同じく逃がしと文字参照を解いた文字列から取り、変換と同じく出現順に 1 つの並びにする
  const decoded = decodeString(markdown);
  const numbers = [
    ...decoded.matchAll(NOTE_NUMBER_REF_IN_TEXT),
    ...decoded.matchAll(NOTE_NUMBER_URL_IN_TEXT),
  ]
    .toSorted((a, b) => a.index - b.index)
    .map((m) => Number(m[1]));
  const ids = [...decoded.matchAll(NOTE_PATH_IN_TEXT)].map((m) => m[1] ?? '');
  return [
    ...[...new Set(titles)]
      .filter((t) => t !== '')
      .map((title) => ({ kind: 'title', title }) as const),
    ...[...new Set(numbers)].map((number) => ({ kind: 'number', number }) as const),
    ...[...new Set(ids)].map((id) => ({ kind: 'id', id }) as const),
  ];
}

/** 原文の中の @ユーザー名。MENTION_REF の前後の境目は見ない（NOTE_NUMBER_REF_IN_TEXT と同じわけで、多めでよい） */
const MENTION_IN_TEXT = new RegExp(`@(${MENTION_HANDLE})`, 'g');

/** 終わりの _ を除いたユーザー名。_@sato_ のように強調の印が名前に続くと、変換では印を除いた名前を読む */
function withoutTrailingUnderscores(handle: string): string {
  let end = handle.length;
  while (handle[end - 1] === '_') end--;
  return handle.slice(0, end);
}

/**
 * 本文の @ユーザー名 のユーザー名（小文字、重複なし、出現順）。変換の前に、その名前の人を探すのに使う。
 * linkRefsIn と同じく本文を解析せずに探すので、コードの中やメールアドレスのものも含む（renderNote が読むものより多いことがある）
 */
export function mentionHandlesIn(markdown: string): string[] {
  const handles = [...decodeString(markdown).matchAll(MENTION_IN_TEXT)].flatMap((m) => {
    const handle = (m[1] ?? '').toLowerCase();
    return [handle, withoutTrailingUnderscores(handle)];
  });
  return [...new Set(handles)];
}

/** 見出しのアンカー。日本語はそのまま残し、空白を - にする */
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[\s　]+/g, '-')
    .replace(/[!-,./:-@[-^`{-~、。「」（）！？]/g, '');
}

interface Collected {
  links: LinkRef[];
  excerpt: string;
  linkContexts: Map<string, LinkContext>;
  mentions: Mention[];
  /** 人のページの URL ごとの、@ユーザー名 で呼んだ人の ID（remarkMentions が作ったリンクのもの） */
  mentionedUsers: Map<string, string>;
  /** remarkNumberLinks が #番号 をリンクに替えて切り離した、そのすぐあとの文字。原文では数字に続いている */
  afterNumbers: Set<Text>;
}

/** リンクの文字の中のものは、リンクを入れ子にせず文字にする */
function remarkWikiLinks(options: RenderOptions, collected: Collected) {
  const linkTo = (title: string): Link => {
    const id = options.resolveTitle?.(title);
    if (typeof id === 'object')
      return {
        type: 'link',
        url: '',
        children: [{ type: 'text', value: title }],
        data: { hName: 'span', hProperties: { className: [`wikilink-${id.reason}`] } },
      };
    return {
      type: 'link',
      url: id ? `/notes/${id}` : `/notes/new?title=${encodeURIComponent(title)}`,
      children: [{ type: 'text', value: title }],
      data: {
        hProperties: {
          className: id ? ['wikilink', 'wikilink-title'] : ['wikilink', 'wikilink-missing'],
        },
      },
    };
  };
  return () => (tree: MdastRoot) => {
    const titles = new Set<string>();
    const replace = (inLink: boolean) => (node: WikiLink, index?: number, parent?: Parent) => {
      if (parent === undefined || index === undefined) return;
      const title = titleOf(node.value);
      if (inLink || title === '') {
        parent.children[index] = { type: 'text', value: decodeString(node.value) };
        return;
      }
      titles.add(title);
      parent.children[index] = linkTo(title);
      return SKIP;
    };
    visit(tree, (node, index, parent) => {
      if (node.type === 'wikiLink') return replace(false)(node, index, parent);
      if (node.type !== 'link' && node.type !== 'linkReference') return;
      visit(node, 'wikiLink', replace(true));
      return SKIP;
    });
    for (const title of titles) collected.links.push({ kind: 'title', title });
  };
}

/**
 * #番号 と行き先が番号だけのリンク [文章](12) を、解決したノートへのリンクにする（#番号 の文字は #番号 のまま）。見つからない番号は書いたままの文字にする（作れるノートがないので）。
 * コード・リンク（[[タイトル]] を解決したものと URL を含む）の中は見ない。解決したリンクは [[タイトル]] と同じく wikilink の印を付け、
 * ID のリンクとしては数えない
 */
function remarkNumberLinks(options: RenderOptions, collected: Collected) {
  const collect = (number: number) => {
    if (!collected.links.some((l) => l.kind === 'number' && l.number === number)) {
      collected.links.push({ kind: 'number', number });
    }
  };
  /**
   * 行き先が番号だけのリンク [文章](12) を、#12 と同じ決まりで解決する。見つかればノートの URL に替え、見つからなければ
   * 書いたままの行き先（読む画面からは /notes/12 になり 404）を残さず、リンクを外して文字だけにする
   */
  const numberedLink = (
    { url, title }: { url: string; title?: string | null },
    node: Link | LinkReference,
    index: number,
    parent: Paragraph,
  ) => {
    const number = NOTE_NUMBER_URL.exec(url.trim())?.[1];
    if (number === undefined) return SKIP;
    collect(Number(number));
    const id = options.resolveNumber?.(Number(number));
    if (id !== undefined) {
      parent.children[index] = {
        type: 'link',
        url: `/notes/${id}`,
        title,
        children: node.children,
        data: { hProperties: { className: ['wikilink'] } },
      };
      return SKIP;
    }
    parent.children.splice(index, 1, ...node.children);
    // 外した文字はふつうの文字なので、続けてその中の #番号 も読む（[#5 を見て](99) の #5 はリンクになる）
    return index;
  };
  return () => (tree: MdastRoot) => {
    // 参照の形のリンク（[文章][r]）の行き先は定義（[r]: 12）にあるので、先に集める（識別子は mdast が正規化済み）
    const definitions = new Map<string, Definition>();
    visit(tree, 'definition', (node: Definition) => {
      if (!definitions.has(node.identifier)) definitions.set(node.identifier, node);
    });
    visit(tree, (node, index, parent) => {
      if (parent !== undefined && index !== undefined) {
        if (node.type === 'link') return numberedLink(node, node, index, parent as Paragraph);
        if (node.type === 'linkReference') {
          const definition = definitions.get(node.identifier);
          return definition === undefined
            ? SKIP
            : numberedLink(definition, node, index, parent as Paragraph);
        }
      }
      if (node.type === 'link' || node.type === 'linkReference') return SKIP;
      if (node.type !== 'text' || parent === undefined || index === undefined) return;
      const { value } = node as Text;
      const parts: PhrasingContent[] = [];
      let last = 0;
      const pushText = (end: number) => {
        if (last === end) return;
        const text: Text = { type: 'text', value: value.slice(last, end) };
        if (last > 0) collected.afterNumbers.add(text);
        parts.push(text);
      };
      for (const m of value.matchAll(NOTE_NUMBER_REF)) {
        const number = Number(m[1]);
        collect(number);
        const id = options.resolveNumber?.(number);
        if (id === undefined) continue;
        pushText(m.index);
        parts.push({
          type: 'link',
          url: `/notes/${id}`,
          children: [{ type: 'text', value: m[0] }],
          data: { hProperties: { className: ['wikilink'] } },
        });
        last = m.index + m[0].length;
      }
      if (parts.length === 0) return;
      pushText(value.length);
      (parent as Paragraph).children.splice(index, 1, ...parts);
      return index + parts.length;
    });
  };
}

/**
 * @ユーザー名 を、その人のページへのリンクにする（文字は書いたまま）。いない人は書いたままの文字にする。
 * コードとリンク（[[タイトル]] と #番号 を解決したものと URL を含む）の中は見ない。
 * @ が大量に並んでも手間が本文の長さに比例するよう、子の並びは親ごとに 1 回で作り直す
 */
function remarkMentions(options: RenderOptions, collected: Collected) {
  const mentionsIn = (node: Text): PhrasingContent[] => {
    const parts: PhrasingContent[] = [];
    let last = 0;
    for (const m of node.value.matchAll(MENTION_REF)) {
      // #12@sato の @ は数字のあとなので読まない（#12 がリンクになって文字が分かれても、結果を変えない）
      if (m.index === 0 && collected.afterNumbers.has(node)) continue;
      const handle = (m[1] ?? '').toLowerCase();
      const userId = options.resolveMention?.(handle);
      if (userId === undefined) continue;
      const url = `/users/${encodeURIComponent(handle)}`;
      collected.mentionedUsers.set(url, userId);
      if (m.index > last) parts.push({ type: 'text', value: node.value.slice(last, m.index) });
      parts.push({
        type: 'link',
        url,
        children: [{ type: 'text', value: m[0] }],
        data: { hProperties: { className: ['mention'] } },
      });
      last = m.index + m[0].length;
    }
    if (last === 0) return [node];
    if (last < node.value.length) parts.push({ type: 'text', value: node.value.slice(last) });
    return parts;
  };
  return () => (tree: MdastRoot) => {
    visit(tree, (node) => {
      if (node.type === 'link' || node.type === 'linkReference') return SKIP;
      if (!('children' in node)) return;
      const parent = node as Paragraph;
      parent.children = parent.children.flatMap((child) =>
        child.type === 'text' ? mentionsIn(child) : [child],
      );
    });
  };
}

/**
 * コードブロックの言語のあとに「:」で続けたファイル名（```ts:src/app.ts）を言語から切り離し、
 * code 要素の data-filename に移す。ファイル名は行の終わりまで（Markdown の解析は、空白から後ろを meta に分ける）。入れ物を作るのは無害化の後（rehypeCodeBlocks）
 */
function remarkCodeFilename() {
  return (tree: MdastRoot) => {
    visit(tree, 'code', (node: Code) => {
      const at = node.lang?.indexOf(':') ?? -1;
      if (node.lang == null || at < 0) return;
      const filename = [node.lang.slice(at + 1), node.meta ?? ''].join(' ').trim();
      node.lang = node.lang.slice(0, at) || null;
      if (filename !== '') node.data = { ...node.data, hProperties: { dataFilename: filename } };
    });
  };
}

/**
 * コードブロック（pre）を入れ物に入れ、ファイル名があれば上に出し、コピーのボタンを付ける。
 * ボタンの名前と、押したときの動きは画面が付ける。無害化の後に足すので、許可の一覧に載せなくてよい
 */
function rehypeCodeBlocks() {
  return (tree: HastRoot) => {
    visit(tree, 'element', (node: Element, index, parent) => {
      if (node.tagName !== 'pre' || parent === undefined || index === undefined) return;
      const code = node.children.find(
        (child): child is Element => child.type === 'element' && child.tagName === 'code',
      );
      const filename = code?.properties.dataFilename;
      if (code !== undefined) delete code.properties.dataFilename;
      const children: ElementContent[] = [];
      if (typeof filename === 'string') {
        children.push({
          type: 'element',
          tagName: 'div',
          properties: { className: ['code-filename'] },
          children: [{ type: 'text', value: filename }],
        });
      }
      children.push(node, {
        type: 'element',
        tagName: 'button',
        properties: { type: 'button', className: ['code-copy'] },
        children: [],
      });
      parent.children[index] = {
        type: 'element',
        tagName: 'div',
        properties: { className: ['code-block'] },
        children,
      };
      return 'skip';
    });
  };
}

/** 画像とキャプションの間が改行だけか（行末の空白 2 つの改行も含む。同じ行に並べた強調はキャプションにしない） */
const isNewline = (between: PhrasingContent[]): boolean =>
  between.length > 0 &&
  between.every((n) => n.type === 'break' || (n.type === 'text' && n.value.trim() === '')) &&
  between.some((n) => n.type === 'break' || (n.type === 'text' && /[\r\n]/.test(n.value)));

/**
 * 画像の次の行に強調だけを書いた段落（![説明](url) の次の行に *キャプション*）を、
 * figure と figcaption にする。段落の区切りが残っている Markdown の木で見るので、詰めたリストの項目
 * （HTML では段落で包まれず、後ろの入れ子のリストや引用と li に並ぶ）でも同じに扱える
 */
function remarkImageCaptions() {
  return (tree: MdastRoot) => {
    visit(tree, 'paragraph', (node: Paragraph, index, parent) => {
      if (parent === undefined || index === undefined) return;
      const [image, ...rest] = node.children;
      const caption = rest.at(-1);
      if (image?.type !== 'image' || caption?.type !== 'emphasis') return;
      if (!isNewline(rest.slice(0, -1))) return;
      // 知らない種類の節は、data.hName の要素になる（mdast-util-to-hast）。段落ではないので、詰めたリストでも包みが外れない
      const figure = {
        type: 'imageFigure',
        data: { hName: 'figure' },
        children: [image, { ...caption, data: { ...caption.data, hName: 'figcaption' } }],
      };
      parent.children[index] = figure as unknown as Paragraph;
      return 'skip';
    });
  };
}

/**
 * 文の途中の改行を、読む画面でも改行（br）にする（段落のほか、見出しやリンクの文字の中も）。Markdown の決まりでは空白になるが、書いた人には改行が消えたように見え、
 * 日本語の文の間に余計な空白も入るため。題・番号・キャプションの記法は改行を文字として読むので、そのあとに変える
 */
function remarkLineBreaks() {
  const withBreaks = (node: PhrasingContent): PhrasingContent[] => {
    const lines = node.type === 'text' ? node.value.split(/\r\n?|\n/) : [];
    if (lines.length < 2) return [node];
    return lines.flatMap((value, line): PhrasingContent[] => [
      ...(line > 0 ? [{ type: 'break' } as const] : []),
      ...(value === '' ? [] : [{ type: 'text', value } as const]),
    ]);
  };
  return (tree: MdastRoot) => {
    visit(tree, (node) => {
      // 行の数だけ引数を渡す splice は、とても長い段落で落ちるので、並びごと入れ替える
      if ('children' in node) {
        node.children = (node.children as PhrasingContent[]).flatMap(withBreaks);
      }
    });
  };
}

/**
 * コメントと、中の <!-- がコメントではないところ（属性の値と、<pre> などの中）。
 * 閉じていないものを終わりまで読むのは、開きの数だけ終わりまで探し直して、長い本文で遅くなるのを避けるため
 */
const COMMENT_OR_LITERAL =
  /<!--(?:-?>|[\s\S]*?(?:-->|$))|<(pre|script|style|textarea)\b[\s\S]*?(?:<\/\1|$)|=\s*(?:"[^"]*(?:"|$)|'[^']*(?:'|$))/gi;

/** コメントを除く。ほかの HTML の途中で閉じていない <!-- は、後ろの文まで消さないよう文字として残す */
const withoutComments = (source: string): string =>
  source.replace(COMMENT_OR_LITERAL, (found, _tag, at: number) =>
    found.startsWith('<!--') && (found.endsWith('-->') || at === 0) ? '' : found,
  );

/** 改行の HTML と、すぐ後ろの原稿の改行（合わせて 1 つの改行）。属性のあるものは含めない */
const BR = /<br\s*\/?>(?:\r\n?|\n)?/gi;

/** 塊（段落など）を直に持つ節。この中の HTML は塊なので、段落にする */
const FLOW_PARENTS = new Set([
  'root',
  'blockquote',
  'listItem',
  'footnoteDefinition',
  'containerBlock',
  'detailsContent',
]);

/**
 * 空行を挟まないリストの項目の段落を、改行でつないで 1 つにする。この項目の段落は <p> にならないので、
 * 分けたままだと HTML だった行と前後の文が同じ行につながる
 */
const joinParagraphs = (blocks: RootContent[]): RootContent[] => {
  const joined: RootContent[] = [];
  for (const block of blocks) {
    const last = joined.at(-1);
    if (block.type === 'paragraph' && last?.type === 'paragraph') {
      last.children.push({ type: 'break' });
      for (const child of block.children) last.children.push(child);
    } else {
      joined.push(block);
    }
  }
  return joined;
};

/** 動画の埋め込みコードとして読む HTML の長さの上限。SharePoint のコードは 1,000 文字ほど。長い HTML を丸ごと木にしない */
const VIDEO_CODE_MAX_LENGTH = 4000;

/** 同じく、タグの数の上限。SharePoint のコードは 6 個。閉じていないタグを重ねた HTML は、短くても何万もの節の木になる */
const VIDEO_CODE_MAX_TAGS = 10;

/** 埋め込みコードが iframe を包む要素 */
const VIDEO_CODE_WRAPPERS = new Set(['div', 'p', 'span']);

/** YouTube の埋め込みコードが、どの動画にも付ける名前 */
const YOUTUBE_DEFAULT_TITLE = 'YouTube video player';

/** HTML が、外部の動画の iframe 1 つだけの埋め込みコードなら、その動画のページの URL と名前。ほかの文字や画像などがあれば、消さないよう動画にしない */
function videoCode(source: string): { url: string; title: string } | undefined {
  if (source.length > VIDEO_CODE_MAX_LENGTH || !/<iframe\s/i.test(source)) return undefined;
  if (source.split('<').length > VIDEO_CODE_MAX_TAGS + 1) return undefined;
  const frames: Element[] = [];
  let hasOther = false;
  visit(fromHtml(source, { fragment: true }), (node) => {
    // iframe の中は、枠を出せないブラウザーのための文字
    if (node.type === 'element' && node.tagName === 'iframe') {
      frames.push(node);
      return SKIP;
    }
    if (node.type === 'text') hasOther ||= node.value.trim() !== '';
    if (node.type === 'element') hasOther ||= !VIDEO_CODE_WRAPPERS.has(node.tagName);
  });
  const [frame] = frames;
  if (frame === undefined || frames.length > 1 || hasOther) return undefined;
  const video = externalVideo(String(frame.properties.src ?? ''));
  if (video === undefined) return undefined;
  const title = String(frame.properties.title ?? '').trim();
  return { url: video.pageUrl, title: title === YOUTUBE_DEFAULT_TITLE ? '' : title };
}

/**
 * 最上位に書いた外部の動画の埋め込みコード（YouTube や SharePoint の「埋め込む」でコピーする iframe）を、URL だけの段落に直す。
 * 書いた HTML は動かさず、動画の URL と名前だけを取り出す。動画の印にするのは、URL だけを書いた行と同じ rehypeBareLinkSlots。
 * HTML を文字にする（remarkHtmlAsText）より先に使う
 */
function remarkVideoCodes() {
  return (tree: MdastRoot) => {
    for (const [index, node] of tree.children.entries()) {
      const video = node.type === 'html' ? videoCode(node.value) : undefined;
      if (video === undefined) continue;
      tree.children[index] = {
        type: 'paragraph',
        children: [{ type: 'link', ...video, children: [{ type: 'text', value: video.url }] }],
      };
    }
  };
}

/**
 * HTML として読まれたところを、動かさずに書いた文字のまま出す。捨てると、コードの印を付けずに書いた「T<string>」の <string> などが
 * 知らせなしに消えて意味が変わるため。コメントは出さず、<br> は改行にする（表のセルには改行を書く記法がない）。
 * 文字の節にしてから HTML にするので、ここから要素や属性は生まれない
 */
function remarkHtmlAsText() {
  return (tree: MdastRoot) => {
    const fromHtml = new Set<unknown>();
    /** 文書の順ですぐ前が <br> か。強調などの終わりに書いた <br> の後ろの改行は親が違うので、親をまたいで持ち越す */
    let afterBreak = false;
    visit(tree, (node, index, parent) => {
      if ('children' in node) {
        if (!node.children.some(({ type }) => type === 'html')) return;
        const isFlow = FLOW_PARENTS.has(node.type);
        const children = (node.children as RootContent[]).flatMap((child): RootContent[] => {
          if (child.type !== 'html') return [child];
          const shown = withoutComments(child.value.trimStart());
          // 改行の節にするのは、このあとの remarkLineBreaks
          const value = (isFlow ? shown.trim() : shown).replace(BR, '\n');
          if (value === '') return [];
          const text: Text = { type: 'text', value };
          fromHtml.add(text);
          return [isFlow ? { type: 'paragraph', children: [text] } : text];
        });
        node.children = (
          node.type === 'listItem' && !node.spread ? joinParagraphs(children) : children
        ) as typeof node.children;
        return;
      }
      if (fromHtml.has(node)) {
        afterBreak = 'value' in node && node.value.endsWith('\n');
        return;
      }
      // <br> の後ろで原稿も改行していれば、合わせて 1 つの改行にする
      if (afterBreak && node.type === 'text') {
        node.value = node.value.replace(/^(?:\r\n?|\n)/, '');
      } else if (afterBreak && node.type === 'break' && parent && index !== undefined) {
        parent.children[index] = { type: 'text', value: '' };
      }
      afterBreak = false;
    });
  };
}

/** URL のスキームを小文字にする */
const lowerScheme = (url: string): string =>
  url.replace(/^[a-z]+:/i, (scheme) => scheme.toLowerCase());

/**
 * リンクと画像の行き先のスキームを小文字にそろえる。無害化は小文字のスキームとだけ照合するので、文の頭で大文字になった
 * Https://… （スマートフォンの入力で起きる）の行き先が消えて、押せないリンクになる。許すスキームは増えない
 */
function remarkUrlSchemes() {
  return (tree: MdastRoot) => {
    visit(tree, (node) => {
      if ('url' in node) node.url = lowerScheme(node.url);
    });
  };
}

/** クエリのない URL とみなすもの。通知のメールから写したノートの URL には印が付いている */
const PLAIN_SEARCHES = ['', `?${MAIL_VISIT_MARK.join('=')}`];

/** URL がノートを指していれば、その ID。ホストは見ない（変換はこのサービスの URL を知らない） */
function noteIdOf(href: string): string | undefined {
  if (!URL.canParse(href)) return undefined;
  const url = new URL(href);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !PLAIN_SEARCHES.includes(url.search) ||
    url.hash !== ''
  ) {
    return undefined;
  }
  return NOTE_PATH.exec(url.pathname)?.[1];
}

/**
 * 行き先がノートのリンクを、ID で指す内部リンクとして集める。HTML は書いたままにする（リンク先を選んだのは書いた人なので、題で探し直さない）。
 * 説明を付けたリンク・URL だけのリンク・参照のリンクを同じに扱えるよう、Markdown の書き方を解いた後（無害化の後）の a 要素で見る。
 * [[タイトル]] を解決したリンク（class が wikilink）は題のリンクとして集めてあるので、ここでは数えない
 */
function rehypeNoteLinks(collected: Collected) {
  return () => (tree: HastRoot) => {
    visit(tree, 'element', (node: Element) => {
      if (node.tagName !== 'a') return;
      const className = node.properties.className;
      if (Array.isArray(className) && className.includes('wikilink')) return;
      const id = linkedNoteId(String(node.properties.href ?? ''));
      if (id === undefined) return;
      if (!collected.links.some((l) => l.kind === 'id' && l.id === id)) {
        collected.links.push({ kind: 'id', id });
      }
    });
  };
}

/** 説明を付けずに URL をそのまま書いたリンクだけの段落なら、そのリンク */
function bareLinkIn(node: HastContent): { href: string; title: string } | undefined {
  // 要素でないもの（文字）に tagName はない
  const { tagName, children } = node as Element;
  if (tagName !== 'p') return undefined;
  let link: ElementContent | undefined;
  for (const child of children) {
    if (child.type === 'text' && child.value.trim() === '') continue;
    // 2 つ目があればリンクだけではない。長い段落を終わりまで調べない
    if (link !== undefined) return undefined;
    link = child;
  }
  if (link?.type !== 'element' || link.tagName !== 'a') return undefined;
  const href = String(link.properties.href ?? '');
  if (lowerScheme(textOf(link)) !== href) return undefined;
  // 名前の改行は空白にする。空行があると、コピーして貼った先のリンクの題がそこで切れ、後半が本文になる
  const title = String(link.properties.title ?? '').replace(/\s+/g, ' ');
  return { href, title: title.trim() };
}

/** 画面が読むときに埋める印の段落。中はリンク 1 つ */
const slotOf = (className: string, href: string, text: string): Element => ({
  type: 'element',
  tagName: 'p',
  properties: { className: [className] },
  children: [
    {
      type: 'element',
      tagName: 'a',
      properties: { href },
      children: [{ type: 'text', value: text }],
    },
  ],
});

/**
 * 最上位の段落に URL だけを書いたもの（説明を付けずに URL をそのまま書いたリンク）を、画面が読むときに埋める印にする。
 * 無害化の後に足すので、本文に書いた class で印を偽れない。埋められなければ、ふつうのリンクに見える
 * - ノート：カードにする。題や書いた人は読む人ごとに読めるかが違い、あとから変わるので、ここでは書き込まない。
 *   リンクはこのサービスの /notes/{ID} に向け、別のホストを書いてもカードと行き先が食い違わないようにする
 * - 外部の動画：本文の中で再生する枠にする（apps/web/lib/external-video.ts）。枠の中の文言は、読む人の言語で違う
 * - ほかのサイト：ジョブ処理が相手のページから読んだ題と画像で、カードにする（packages/core の link-card.ts）。リンクに題（"…"）を付けてあれば、
 *   書いた人の決めた見せ方なのでそのままにする
 */
function rehypeBareLinkSlots() {
  return (tree: HastRoot) => {
    for (const [index, node] of tree.children.entries()) {
      const link = bareLinkIn(node);
      if (link === undefined) continue;
      const id = noteIdOf(link.href);
      const video = externalVideo(link.href);
      if (id !== undefined) {
        tree.children[index] = slotOf('note-card-slot', `/notes/${id}`, link.href);
      } else if (video !== undefined) {
        const text = link.title || video.pageUrl;
        tree.children[index] = slotOf('external-video-slot', video.pageUrl, text);
      } else if (link.title === '' && /^https?:/.test(link.href)) {
        tree.children[index] = slotOf('link-card-slot', link.href, link.href);
      }
    }
  };
}

/**
 * 色を付ける言語。rehype-highlight の既定（37 言語）には PowerShell・cmd・Dockerfile などがないので、lowlight の全言語を使う。
 * http だけは除く。ヘッダーのあとの本文の言語を全言語で試して推測するので、長い本文で変換が時間の上限を超える
 */
const { http: _http, ...CODE_LANGUAGES } = all;

/** 画像として受け付けるファイルの、名前の終わり */
const IMAGE_NAME = /\.(?:png|jpe?g|gif|webp|svg)$/i;

/**
 * 画像の書き方 ![説明](/files/…) で書いた添付ファイルが画像か。書いた人がアップロードしたファイルなら種類で決める。
 * ほかの人のファイルの種類は、読めない人に知らせないよう resolveFile が答えないので、名前で決める
 */
function isImageFile({ id, path }: { id: string; path: string }, options: RenderOptions): boolean {
  const kind = options.resolveFile?.(id)?.kind;
  return kind === undefined ? IMAGE_NAME.test(path) : kind === 'image';
}

/** 要素が添付ファイルを指していれば、その ID とパス。リンクは href、画像は src で見る */
function fileOf(node: Element): { id: string; path: string } | undefined {
  const path = String((node.tagName === 'img' ? node.properties.src : node.properties.href) ?? '');
  const id = FILE_PATH.exec(path)?.[1];
  return id === undefined ? undefined : { id, path };
}

/** 添付ファイルへの、href と文字だけのリンク。文字がなければファイル名にする */
function fileLink(path: string, node: Element, markdown?: string): Element {
  const name = decodedFilename(path.slice(path.lastIndexOf('/') + 1));
  const label = textOf(node);
  // 強調や HTML のコメントは変換後に記号や位置を失うので、貼り付け時のリンク名を原文と比べる
  const start = node.position?.start.offset;
  const original = start !== undefined && markdown?.startsWith(`[${attachmentLabel(name)}]`, start);
  const text = label.trim() === '' || original ? name : label;
  return {
    type: 'element',
    tagName: 'a',
    properties: { href: path },
    children: [{ type: 'text', value: text }],
  };
}

type HastContent = HastRoot['children'][number];

const isBlank = (node: HastContent) =>
  (node.type === 'text' && node.value.trim() === '') ||
  (node.type === 'element' && node.tagName === 'br');

/** 添付ファイルの画像の書き方だけが並び、画像でないファイルの混ざった段落なら、1 つずつの段落にする。ほかはそのまま */
function splitEmbeds(node: HastContent, options: RenderOptions): HastContent[] {
  if (node.type !== 'element' || node.tagName !== 'p') return [node];
  const items = node.children.filter((child) => !isBlank(child));
  const files = items.map((item) =>
    item.type === 'element' && item.tagName === 'img' ? fileOf(item) : undefined,
  );
  if (files.includes(undefined)) return [node];
  if (files.every((file) => file !== undefined && isImageFile(file, options))) return [node];
  return items.map((item) => ({ ...node, children: [item], position: item.position }));
}

/**
 * 最上位の段落に添付ファイルだけを書いたものを、画面が埋める印にする。
 * - リンク [ファイル名](/files/…)（書く画面が PDF などを貼ると入れる形）は、ファイルのカードの印（file-card-slot）
 * - 画像の書き方 ![説明](/files/…) で画像でないファイルを書いたものは、本文の中に表示する埋め込みの印（file-embed-slot）
 * PDF の表紙やページ数は読む人ごとに読めるかが違い、あとから（ジョブ処理が読み終えると）変わるので、
 * ここでは書き込まず、画面が読むときに埋める。中身は href と文字だけのリンクに作り直す（強調や title は落とす）ので、埋められなければふつうのリンクに見え、
 * 画面が文字列で探しても、属性の値を印の終わりと取り違えない。無害化の後に足すので、本文に書いた class で印を偽れない。
 * 埋め込みの書き方がいくつも並ぶだけの段落（続けて、または 1 行ずつ添付すると入る形）は、1 つずつの段落に分ける。
 *
 * 名前で画像でないと決めたもの（isImageFile）も印にするので、読めるかも種類も、画面が読む人の権限で確かめる
 */
function rehypeFileSlots(options: RenderOptions, markdown: string) {
  return () => (tree: HastRoot) => {
    tree.children = tree.children.flatMap((node) => splitEmbeds(node, options));
    for (const node of tree.children) {
      if (node.type !== 'element' || node.tagName !== 'p') continue;
      const [only, ...rest] = node.children.filter((child) => !isBlank(child));
      if (rest.length > 0 || only?.type !== 'element') continue;
      if (only.tagName !== 'a' && only.tagName !== 'img') continue;
      const file = fileOf(only);
      if (file === undefined) continue;
      if (only.tagName === 'img' && isImageFile(file, options)) continue;
      node.properties = {
        className: [only.tagName === 'a' ? 'file-card-slot' : 'file-embed-slot'],
      };
      node.children = [fileLink(file.path, only, markdown)];
    }
  };
}

/** 小さくした写真を読む URL の終わり */
const SMALL_VARIANT = '?variant=small';

/**
 * 小さくした写真の URL なら、本体の URL にする。読む画面で「画像のアドレスをコピー」すると小さいほうの URL になり、
 * そのまま本文に書かれると、拡大しても元の細かさで見られない
 */
function originalImageUrl(src: string): string {
  if (!src.endsWith(SMALL_VARIANT) || !URL.canParse(src, PAGE_URL)) return src;
  return FILE_PATH.test(new URL(src, PAGE_URL).pathname)
    ? src.slice(0, -SMALL_VARIANT.length)
    : src;
}

/** 本文の画像が画面に占める幅。狭い画面では画面の幅、広い画面では本文の幅（画面の globals.css で、読む画面の幅 842px から面の余白と枠を引いた 760px）までになる */
const BODY_SIZES = '(max-width: 760px) 100vw, 760px';

/**
 * 添付の画像に縦横を書き、小さくした写真があれば、画面の細かさに合うほうをブラウザーに選ばせる（拡大するときは画面が src の本体を読む）。ブラウザーが、画像が届く前にその場所を空け、下の文章が動かない（幅に収めるのは画面の CSS）。
 * 場所を空けられる画像は、画面に近づいてから読み込ませる。縦横の分からない画像をあとから読み込むと、読んでいる所が動く
 * 画像でないファイルは、印（rehypeFileSlots）にならない所（文の途中、リスト、キャプションの付いたもの）では壊れた画像になるので、リンクにする
 */
function rehypeFileImages(options: RenderOptions) {
  return () => (tree: HastRoot) => {
    visit(tree, 'element', (node: Element, index, parent) => {
      if (node.tagName !== 'img' || parent === undefined || index === undefined) return;
      const { src } = node.properties;
      if (typeof src === 'string') node.properties.src = originalImageUrl(src);
      const file = fileOf(node);
      if (file === undefined) return;
      if (isImageFile(file, options)) {
        const known = options.resolveFile?.(file.id);
        if (known?.kind === 'image' && known.imageSize !== null) {
          Object.assign(node.properties, known.imageSize, { loading: 'lazy' });
          if (known.smallWidth) {
            node.properties.srcSet = `${file.path}${SMALL_VARIANT} ${known.smallWidth}w, ${file.path} ${known.imageSize.width}w`;
            node.properties.sizes = BODY_SIZES;
          }
        }
      }
      // リンクの中では、リンクを入れ子にしない
      else if (!(parent.type === 'element' && parent.tagName === 'a')) {
        parent.children[index] = fileLink(file.path, node);
      }
    });
  };
}

/**
 * 相対の URL を解くときの仮のページ。スキームは http と https のどちらとも違うものにする。
 * 同じスキームだと、https:example.com/a.png のような URL が、ホストのない相対のパスとして解かれる
 */
const PAGE_URL = 'ftp://page.invalid/';

/**
 * 外部の画像の URL か。http:example.com/a.png や //example.com/a.png も外部になるので、URL の規格どおりに解いて見る。
 * 変換はこのサービスのオリジンを知らないので、パスが添付ファイルの形なら、画像のアドレスを写して貼った自分の添付とみなす
 * （別のホストの同じ形の URL でも、画面の CSP が読み込みを止める）
 */
function isExternalImage(src: string): boolean {
  if (!URL.canParse(src, PAGE_URL)) return false;
  const url = new URL(src, PAGE_URL);
  return url.origin !== new URL(PAGE_URL).origin && !FILE_PATH.test(url.pathname);
}

/**
 * 外部の画像を、画像を開くリンクにする。読み込むと「誰がいつどのノートを読んだか」が外に漏れるので画面の CSP が止めていて、
 * img のままでは壊れた画像の印しか出ない。リンクの中の画像は、リンクを入れ子にできないので文字だけにする。
 * わけの文言は言語ごとに違うので、場所（external-image-note）だけを書き、画面が入れる。
 * 平文やリンクのまわりに画像の代わりの文字が混ざらないよう、本文の文字を集め終えたあとに置き換える
 */
function rehypeExternalImages() {
  return (tree: HastRoot) => {
    const replace = (parent: HastRoot | Element, inLink: boolean) => {
      for (const [index, node] of parent.children.entries()) {
        if (node.type !== 'element') continue;
        const src = String(node.properties.src ?? '');
        if (node.tagName !== 'img' || !isExternalImage(src)) {
          replace(node, inLink || node.tagName === 'a');
          continue;
        }
        const text = String(node.properties.alt ?? '') || src;
        parent.children[index] = {
          type: 'element',
          tagName: inLink ? 'span' : 'a',
          properties: {
            ...(inLink ? {} : { href: src }),
            className: ['external-image'],
            dataSrc: src,
          },
          children: [
            { type: 'text', value: text },
            {
              type: 'element',
              tagName: 'span',
              properties: { className: ['external-image-note'] },
              children: [],
            },
          ],
        };
      }
    };
    replace(tree, false);
  };
}

/**
 * 変換した HTML の長さの上限（文字数）。本文は要求の上限（1 MiB）まで書けて、参照リンクの行き先のように 1 度書いたものを
 * 何度も HTML に写す記法があるので、出力にも上限が要る。文章の HTML は長さの数倍、色付けしたコードは 20 倍ほど、数式は 100 倍を超えるので、
 * 上限いっぱいのコードと、数式だけで 200 KB ほどの本文までは通る広さにする
 */
export const HTML_MAX_LENGTH = 32 * 1024 * 1024;

/** 表の足りない升目 1 つを、HTML の何文字分と数えるか。HTML では短いが、木では 1 つの要素になり、メモリーを使う */
const EMPTY_CELL_LENGTH = 100;

/** 変換した HTML が HTML_MAX_LENGTH を超えた */
export class HtmlTooLargeError extends Error {}

/** 足した長さが HTML_MAX_LENGTH を超えたら HtmlTooLargeError を投げる */
function lengthGuard() {
  let total = 0;
  return (length: number) => {
    total += length;
    if (total > HTML_MAX_LENGTH) throw new HtmlTooLargeError();
  };
}

/**
 * remarkRehype が本文より増やすものを、増やす前に数える。参照リンクと参照画像には行き先と題を参照ごとに写し、
 * 表の行には見出しの列の数まで空の升目を足す
 */
function remarkExpansionGuard() {
  return (tree: MdastRoot) => {
    const definitions = new Map<string, number>();
    visit(tree, 'definition', ({ identifier, url, title }) => {
      // 同じ名前の定義は、先に書いたものが使われる
      if (!definitions.has(identifier)) {
        definitions.set(identifier, url.length + (title?.length ?? 0));
      }
    });
    const add = lengthGuard();
    visit(tree, 'table', ({ children: rows }) => {
      const columns = rows[0]?.children.length ?? 0;
      for (const { children: cells } of rows) {
        add(Math.max(0, columns - cells.length) * EMPTY_CELL_LENGTH);
      }
    });
    visit(tree, ['linkReference', 'imageReference'], (node) => {
      if ('identifier' in node) add(definitions.get(node.identifier) ?? 0);
    });
  };
}

/** HTML の文字列を作る前に、文字と属性の値の長さを数える。& などの置き換えで延びる分は、作ったあとに確かめる（renderNote） */
function rehypeSizeGuard() {
  return (tree: HastRoot) => {
    const add = lengthGuard();
    visit(tree, (node) => {
      if ('value' in node) add(node.value.length);
      if (node.type !== 'element') return;
      add(node.tagName.length * 2);
      for (const [name, value] of Object.entries(node.properties)) {
        add(name.length + String(value ?? '').length);
      }
    });
  };
}

/** マクロを定義する命令。KaTeX の展開の回数の上限の内でも、定義したマクロを繰り返せば出力が入力の数千倍に膨らむ */
const MATH_MACRO_DEFINITION =
  /\\(?:[gex]?def|let|futurelet|(?:re)?newcommand|providecommand|(?:re)?newenvironment)(?![a-zA-Z])/;

/** rehype-katex が描く code の class。` ```math ` は remark-math を通らず language-math のまま届く */
const MATH_CLASS_NAMES = new Set(['math-inline', 'math-display', 'language-math']);

/**
 * マクロを定義する数式を、KaTeX に渡さずに誤りとして出す（KaTeX の書き間違いと同じ形）。
 * 数式は class が MATH_CLASS_NAMES の code（独立した数式は pre の中）で届く
 */
function rehypeMathMacroGuard() {
  return (tree: HastRoot) => {
    visit(tree, 'element', (node: Element, index, parent) => {
      if (parent === undefined || index === undefined) return;
      const code =
        node.tagName === 'pre' && node.children[0]?.type === 'element' ? node.children[0] : node;
      const className = code.tagName === 'code' ? code.properties.className : undefined;
      if (!Array.isArray(className)) return;
      if (!className.some((name) => MATH_CLASS_NAMES.has(String(name)))) return;
      const source = textOf(code);
      if (!MATH_MACRO_DEFINITION.test(source)) return;
      parent.children[index] = {
        type: 'element',
        tagName: 'span',
        properties: {
          // わけ（マクロを定義する命令は使えない）は、画面が title に出す
          className: ['katex-error', 'math-macro'],
          style: 'color:var(--color-danger)',
        },
        children: [{ type: 'text', value: source }],
      };
      return 'skip';
    });
  };
}

/**
 * 数式の TeX を、図の data-source と同じく math の data-source にも持たせる。KaTeX が TeX を書く annotation は表示されないので、
 * ブラウザーでコピーすると落ち、書く画面に貼っても数式に戻せない
 */
function rehypeMathSources() {
  return (tree: HastRoot) => {
    visit(tree, { type: 'element', tagName: 'math' }, (math) => {
      visit(math, { type: 'element', tagName: 'annotation' }, (annotation) => {
        math.properties.dataSource = textOf(annotation).trim();
      });
      return 'skip';
    });
  };
}

/**
 * 要素の文字。画像は代わりの文字（alt）で数える（画像だけの見出しにも、目次とリンクの名前が付くように）。
 * 脚注の番号は数えない（番号は前に脚注を足すと変わるので、見出しのアンカーに入れると節へのリンクが切れる）
 */
function textOf(node: ElementContent): string {
  if (node.type === 'text') return node.value;
  if (node.type !== 'element' || node.properties.dataFootnoteRef !== undefined) return '';
  if (node.tagName === 'img') return String(node.properties.alt ?? '');
  return node.children.map(textOf).join('');
}

/**
 * 見出しの文字とアンカーの長さの上限（切ったところに付ける「…」と、重なりを分ける連番は数えない）。見出しは、目次のほかに、
 * リンクごとのまわりの文や意味検索の節ごとに写す。段落を丸ごと見出しにした本文でも、写しが本文の長さとリンクの数の積にならないようにする。
 * 本文の見出しそのものは切らない
 */
export const HEADING_MAX_LENGTH = 200;

function rehypeHeadingAnchors(headings: Heading[]) {
  return () => (tree: HastRoot) => {
    /** 振ったアンカー。アンカーは見出しの節を指す識別子なので重ねない */
    const used = new Set<string>();
    // 脚注の一覧の見出しは、参照が aria-describedby で指す id を初めから持つ。その id は変えず、本文の見出しにも使わない
    visit(tree, 'element', (node: Element) => {
      if (typeof node.properties.id === 'string') used.add(node.properties.id);
    });
    /** 文字ごとに、次に試す連番 */
    const next = new Map<string, number>();
    visit(tree, 'element', (node: Element, _index, parent) => {
      const match = /^h([1-6])$/.exec(node.tagName);
      if (!match || node.properties.id !== undefined) return;
      const full = node.children.map(textOf).join('');
      const cut = head(full, HEADING_MAX_LENGTH);
      const text = cut === full ? full : `${cut}…`;
      // id は window の同じ名前の変数を隠すので、Next.js の __next_f などと重なると画面が動き出さない。__ で始まる名前は使わない
      const base = (slugify(cut) || 'section').replace(/^__/, 'h__');
      let n = next.get(base) ?? 0;
      let anchor = n === 0 ? base : `${base}-${n}`;
      while (used.has(anchor)) anchor = `${base}-${++n}`;
      next.set(base, n + 1);
      used.add(anchor);
      node.properties = { ...node.properties, id: anchor };
      // 節は原文を見出しから切るので、引用やリストの中の見出しは節にできない（切ると「> 」や「- 」が崩れる）
      const offset = parent?.type === 'root' ? node.position?.start.offset : undefined;
      if (offset === undefined) return;
      headings.push({ depth: Number(match[1]), text, anchor, offset });
      // 文字のない見出し（代わりの文字のない画像だけなど）は、リンクに名前を付けられないので付けない
      if (text.trim() === '') return;
      // 目次に出す見出しだけに、その見出しの URL を取るリンクを付ける。名前は見出しの文字だけにし、「…へのリンク」は画面が足す。無害化の後に足すので、許可の一覧に載せなくてよい
      node.children.push({
        type: 'element',
        tagName: 'a',
        properties: {
          href: `#${anchor}`,
          className: ['heading-anchor'],
          ariaLabel: text,
        },
        children: [linkIcon()],
      });
    });
  };
}

/**
 * 見出しのリンクのアイコン（鎖の線画。形は Lucide、apps/web/components/ui/LICENSE.lucide）。色は文字の色を引き継ぎ、名前はリンクの aria-label で伝える
 */
const linkIcon = (): Element => ({
  type: 'element',
  tagName: 'svg',
  properties: {
    ariaHidden: 'true',
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '2',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
  },
  children: [
    'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71',
    'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
  ].map((d) => ({ type: 'element', tagName: 'path', properties: { d }, children: [] })),
});

/** HTML の id と、それを指すページの中のリンク・読み上げの結び付け（RenderOptions の idPrefix）の前に prefix を付ける */
function rehypePrefixIds(prefix: string) {
  return () => (tree: HastRoot) => {
    if (prefix === '') return;
    // 読み上げの結び付けは、空白で区切った id の並び（hast では配列）
    const refs = (value: string[] | undefined) => value?.map((v) => `${prefix}${v}`);
    visit(tree, 'element', (node: Element) => {
      const p = node.properties;
      if (typeof p.id === 'string') p.id = `${prefix}${p.id}`;
      if (typeof p.href === 'string' && p.href.startsWith('#'))
        p.href = `#${prefix}${p.href.slice(1)}`;
      p.ariaLabelledBy = refs(p.ariaLabelledBy);
      p.ariaDescribedBy = refs(p.ariaDescribedBy);
    });
  };
}

/** 抜粋と、リンクを含む一文の長さ（UTF-16 の文字数）。切ったところに付ける「…」は数えない */
export const CONTEXT_LENGTH = 100;

/** 長い一文を切るとき、リンクより前に残す長さ */
const CONTEXT_BEFORE = 30;

/** 文字を持つブロック。ここに書いた文字が一文になる */
const TEXT_BLOCKS = new Set([
  'p',
  'li',
  'td',
  'th',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'dt',
  'dd',
  'figcaption',
  'summary',
  'caption',
]);

/** ブロック。文の中の文字に入れず、ブロックごとに文字を取る */
const BLOCKS = new Set([
  ...TEXT_BLOCKS,
  'ul',
  'ol',
  'dl',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'blockquote',
  'aside',
  'details',
  'div',
  'figure',
  'section',
  'pre',
  'hr',
]);

/** 平文に入れない要素。画像（添付の中身は文字にしない）、見出しのリンクのアイコン、脚注の番号と戻るリンク */
function isOmitted(node: Element): boolean {
  if (node.tagName === 'img') return true;
  if (node.tagName !== 'a') return false;
  const className = node.properties.className;
  return (
    (Array.isArray(className) && className.includes('heading-anchor')) ||
    node.properties.dataFootnoteRef !== undefined ||
    node.properties.dataFootnoteBackref !== undefined
  );
}

/** ノートへのリンクなら、リンク先の ID。[[タイトル]] を解決したリンク（wikilink）は href の ID、ほかは ID で指すリンクの決まり（linkedNoteId） */
function noteLinkTarget(node: Element): string | undefined {
  if (node.tagName !== 'a' || isOmitted(node)) return undefined;
  const href = String(node.properties.href ?? '');
  const className = node.properties.className;
  if (Array.isArray(className) && className.includes('wikilink')) {
    return className.includes('wikilink-missing')
      ? undefined
      : /^\/notes\/([^/?#]+)$/.exec(href)?.[1];
  }
  return linkedNoteId(href);
}

/** 要素の中に画像があるか */
function hasImage(node: Element): boolean {
  return node.children.some(
    (child) => child.type === 'element' && (child.tagName === 'img' || hasImage(child)),
  );
}

/**
 * ノートへのリンク（noteLinkTarget）のすぐ後ろに、内部リンクの下見の印
 * <span class="link-preview-slot" data-note-id="{ID}" data-label="{リンクの文字}"></span> を置く。
 * 読めるかは読む人ごとに違い、あとから変わるので、ここではボタンを書かず、画面が読むときに読めたノートの印だけを「概要」のボタンにする。
 * 画面は印を文字列で探す。無害化の後に足すので本文に書いた class で印を偽れず、属性の値の " は逃がされるので属性の中に印の形は現れない。
 * 見出しの中・ノートのカード・画像のリンクには置かない。図（Mermaid の click）とコードは、この時点ではまだ a 要素でないので置かれない
 */
function rehypeLinkPreviewSlots() {
  return (tree: HastRoot) => {
    visit(tree, 'element', (node: Element, index, parent) => {
      const className = node.properties.className;
      if (/^h[1-6]$/.test(node.tagName)) return SKIP;
      if (Array.isArray(className) && className.includes('note-card-slot')) return SKIP;
      const id = noteLinkTarget(node);
      if (id === undefined || hasImage(node) || parent === undefined || index === undefined) return;
      parent.children.splice(index + 1, 0, {
        type: 'element',
        tagName: 'span',
        properties: {
          className: ['link-preview-slot'],
          dataNoteId: id,
          dataLabel: textOf(node).replace(/\s+/g, ' ').trim(),
        },
        children: [],
      });
      return [SKIP, index + 2];
    });
  };
}

/** ブロックの文字の中の、ノートへのリンクかメンション。id はリンク先のノートか、呼んだ人 */
interface Reference {
  id: string;
  start: number;
  end: number;
}

/**
 * ブロックの中の文字（入れ子のブロックを除く）と、その中のノートへのリンクとメンションの位置。改行（br と原文の改行）は \n。
 * mentionOf は、要素がメンションなら呼んだ人の ID を返す
 */
function blockText(
  block: Element,
  mentionOf: (node: Element) => string | undefined,
): { text: string; links: Reference[]; mentions: Reference[] } {
  let text = '';
  const links: Reference[] = [];
  const mentions: Reference[] = [];
  const walk = (node: ElementContent) => {
    if (node.type === 'text') text += node.value;
    if (node.type !== 'element' || BLOCKS.has(node.tagName) || isOmitted(node)) return;
    if (node.tagName === 'br') text += '\n';
    const id = noteLinkTarget(node);
    const userId = mentionOf(node);
    const start = text.length;
    for (const child of node.children) walk(child);
    if (id !== undefined) links.push({ id, start, end: text.length });
    if (userId !== undefined) mentions.push({ id: userId, start, end: text.length });
  };
  for (const child of block.children) walk(child);
  return { text, links, mentions };
}

/** 本文の平文（入れ子のブロックも含む）。ブロックの間は空白にする */
function plainText(node: ElementContent): string {
  if (node.type === 'text') return node.value;
  if (node.type !== 'element' || isOmitted(node) || node.tagName === 'pre') return '';
  const text = node.children.map(plainText).join('');
  return BLOCKS.has(node.tagName) ? ` ${text} ` : text;
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;

/** 文字列の先頭から length 文字。サロゲートペアは途中で切らない */
function head(text: string, length: number): string {
  if (text.length <= length) return text;
  return text.slice(0, isHighSurrogate(text.charCodeAt(length - 1)) ? length - 1 : length);
}

/** 文字列の末尾の length 文字。サロゲートペアは途中で切らない */
function tail(text: string, length: number): string {
  if (text.length <= length) return text;
  const start = text.length - length;
  return text.slice(isHighSurrogate(text.charCodeAt(start - 1)) ? start + 1 : start);
}

/** 空白と改行を 1 つの空白につめる */
const squash = (text: string) => text.replace(/\s+/g, ' ');

/** 一文の区切り。句点・感嘆符・疑問符、改行、後ろが空白か終わりのピリオド */
const SENTENCE_END = /[。．！？!?\n]|\.(?=\s|$)/g;

/** 昇順の並び values の中の、limit より小さいものの数 */
function countBelow(values: number[], limit: number): number {
  let [low, high] = [0, values.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((values[middle] ?? limit) < limit) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * read(長さ) で読む範囲を、空白をつめても CONTEXT_LENGTH 文字を超えるか、全体（length 文字）を読むまで広げ、つめた文字を返す。
 * 一文は CONTEXT_LENGTH 文字までしか使わないので、区切りのない長い文でも、リンクごとに文の全体を読まずに済む
 */
function squashEnough(length: number, read: (size: number) => string): string {
  for (let size = CONTEXT_LENGTH * 2; ; size *= 2) {
    const text = squash(read(Math.min(size, length)));
    if (size >= length || text.trim().length > CONTEXT_LENGTH) return text;
  }
}

/**
 * ブロックの文字 text から、start から end（リンクの文字）を含む一文を切り出す関数を返す。リンクだけの文なら空。
 * 1 つのブロックにリンクが大量にあっても手間が 2 乗にならないよう、文の区切りはブロックごとに 1 回だけ探す
 */
function sentencesOf(text: string): (start: number, end: number) => string {
  let found: number[] | undefined;
  return (start, end) => {
    found ??= [...text.matchAll(SENTENCE_END)].map((m) => m.index);
    const ends = found;
    const from = (ends[countBelow(ends, start) - 1] ?? -1) + 1;
    const to = (ends[countBelow(ends, end)] ?? text.length - 1) + 1;
    const before = squashEnough(start - from, (n) => text.slice(start - n, start)).trimStart();
    const link = squash(text.slice(start, end));
    const after = squashEnough(to - end, (n) => text.slice(end, end + n)).trimEnd();
    if (before.trim() === '' && after.trim() === '') return '';
    if (before.length + link.length + after.length <= CONTEXT_LENGTH) return before + link + after;
    const kept = tail(before, CONTEXT_BEFORE);
    const rest = kept + link + after;
    const cut = head(rest, CONTEXT_LENGTH);
    return `${kept.length < before.length ? '…' : ''}${cut}${cut.length < rest.length ? '…' : ''}`;
  };
}

/**
 * 抜粋とリンクのまわりと、呼んだ人を集める。リンクのまわりは、最上位の見出しを追いながらブロックをたどり、ブロックの文字からリンクを含む一文を切り出す。
 * 見出しの文字は目次と同じもの（headings）を使う。カードの印を付けた後、数式とコードを描く前（code・pre のまま）に読む
 */
function rehypeTextContexts(headings: Heading[], collected: Collected) {
  return () => (tree: HastRoot) => {
    const contexts = new Map<string, LinkContext>();
    // 見出しが多くても見出しごとに一覧を探し直さないよう、アンカーから文字を引けるようにしておく
    const headingText = new Map(headings.map((h) => [h.anchor, h.text]));
    let heading: LinkContext['heading'] = null;
    /** 呼んだ人の ID ごとの、最初に呼んだ所の一文 */
    const mentioned = new Map<string, string>();
    const mentionOf = ({ tagName, properties: { className, href } }: Element) =>
      tagName === 'a' && Array.isArray(className) && className.includes('mention')
        ? collected.mentionedUsers.get(String(href))
        : undefined;
    const visitBlock = (block: Element, inHeading: boolean) => {
      const { text, links, mentions } = blockText(block, mentionOf);
      const sentenceAt = sentencesOf(text);
      const sentenceOf = ({ start, end }: Reference) => (inHeading ? '' : sentenceAt(start, end));
      for (const link of links) {
        if (contexts.has(link.id)) continue;
        contexts.set(link.id, { heading, sentence: sentenceOf(link) });
      }
      for (const mention of mentions) {
        if (!mentioned.has(mention.id)) mentioned.set(mention.id, sentenceOf(mention));
      }
      for (const child of block.children) {
        if (child.type === 'element' && BLOCKS.has(child.tagName)) visitBlock(child, false);
      }
    };
    let excerpt = '';
    for (const node of tree.children) {
      if (node.type !== 'element') continue;
      const isHeading = /^h[1-6]$/.test(node.tagName);
      if (isHeading) {
        const anchor = String(node.properties.id ?? '');
        const text = headingText.get(anchor) ?? '';
        heading = text.trim() === '' ? null : { text, anchor };
      }
      visitBlock(node, isHeading);
      // 書き出しだけを使うので、長さを超えたら足さない
      if (excerpt.trim().length <= CONTEXT_LENGTH && !isHeading && !isExcerptOmitted(node)) {
        excerpt = squash(excerpt + plainText(node));
      }
    }
    const flat = excerpt.trim();
    const cut = head(flat, CONTEXT_LENGTH);
    collected.excerpt = cut.length < flat.length ? `${cut}…` : cut;
    collected.linkContexts = contexts;
    collected.mentions = [...mentioned].map(([userId, sentence]) => ({ userId, sentence }));
  };
}

/** 画面が読むときに埋める印のうち、抜粋に入れないもの。外のサイトのリンク（link-card-slot）は、URL のまま抜粋に入れる */
const EXCERPT_OMITTED_SLOTS = [
  'note-card-slot',
  'file-card-slot',
  'file-embed-slot',
  'external-video-slot',
];

/** 抜粋に入れない最上位のブロック。ノートとファイルのカード、ファイルと動画の埋め込み（題や名前は読むときに埋める）と脚注 */
function isExcerptOmitted(node: Element): boolean {
  const className = node.properties.className;
  return (
    node.tagName === 'section' ||
    (Array.isArray(className) && EXCERPT_OMITTED_SLOTS.some((slot) => className.includes(slot)))
  );
}

const schema: SanitizeSchema = {
  ...defaultSchema,
  clobberPrefix: '',
  attributes: {
    ...defaultSchema.attributes,
    // 既定の className の許可（脚注用）を、ノートのリンクとメンション用のクラスも含めて置き換える
    a: [
      ...(defaultSchema.attributes?.a ?? []).filter(
        (attr) => !(Array.isArray(attr) && attr[0] === 'className'),
      ),
      [
        'className',
        'data-footnote-backref',
        'wikilink',
        'wikilink-title',
        'wikilink-missing',
        'mention',
      ],
    ],
    // ファイル名（remarkCodeFilename が付け、rehypeCodeBlocks が外す）と数式の印（remark-math が付け、rehype-katex が描く）
    code: [
      ...(defaultSchema.attributes?.code ?? []).filter(
        (attr) => !(Array.isArray(attr) && attr[0] === 'className'),
      ),
      ['className', /^language-./, 'math-inline', 'math-display'],
      'dataFilename',
    ],
    // メッセージ（:::message）とアコーディオン（:::details）の中身
    aside: [['className', 'message', 'message-alert']],
    div: [...(defaultSchema.attributes?.div ?? []), ['className', 'details-content']],
    span: [['className', 'wikilink-ambiguous', 'wikilink-unavailable']],
    summary: [['className', 'details-untitled']],
  },
  // キャプションつきの画像（remarkImageCaptions）
  tagNames: [...(defaultSchema.tagNames ?? []), 'aside', 'figure', 'figcaption'],
};

/**
 * 先頭の BOM を改行にして読む。構文解析は BOM を数えずに読み飛ばすので、そのままだと、見出しやリンクの位置がすべて原文と 1 文字ずれる。
 * 消すと長さが変わるので、本文の意味を変えない空行にする
 */
function remarkCountBom(this: Processor) {
  const { parser } = this;
  if (parser) this.parser = (markdown, file) => parser(markdown.replace(/^\uFEFF/, '\n'), file);
}

function noteParser(source?: string) {
  return (
    unified()
      .use(remarkParse)
      .use(remarkCountBom)
      .use(remarkGfm, STRIKETHROUGH)
      // 日本語の文は空白を挟まずに書くので、強調の端と URL の終わりを読み分ける
      .use(remarkCjkEmphasis)
      .use(remarkBareUrls, { source })
      .use(remarkContainerBlock)
      // `$…$` は remark-math の既定だと「$5 と $10」も数式になるので、Pandoc と同じ決まりで別に読む
      .use(remarkMath, { singleDollarTextMath: false })
      .use(remarkMathText)
      // 題の中の記号をほかの記法と読まないよう、[[タイトル]] はどの記法より先に読む
      .use(remarkWikiLinkSyntax)
  );
}

/** wikilink-title がない公開版では番号リンクと印が同じなので、原文にもある題だけを引き継ぐ。 */
export function publishedTitleTargets(body: string, html: string): Map<string, string | null> {
  const targets = new Map<string, string | null>();
  const legacy = new Map<string, string | null>();
  const unresolved = new Set<string>();
  visit(fromHtml(html, { fragment: true }), 'element', (node) => {
    const classes = node.properties.className;
    const [child] = node.children;
    if (!Array.isArray(classes) || node.children.length !== 1 || child?.type !== 'text') return;
    const title = child.value;
    // 読めなくなった ID は HTML に残さない。別の同名ノートに移さないため再選択を求める。未確定の候補は次回も探す。
    if (classes.includes('wikilink-unavailable')) targets.set(title, null);
    if (classes.includes('wikilink-missing') || classes.includes('wikilink-ambiguous'))
      unresolved.add(title);
    if (!classes.includes('wikilink')) return;
    const id = noteLinkTarget(node);
    if (!id) return;
    if (classes.includes('wikilink-title')) targets.set(title, id);
    else legacy.set(title, legacy.has(title) && legacy.get(title) !== id ? null : id);
  });
  if (targets.size || !legacy.size) return targets;
  visit(noteParser().parse(body), (node) => {
    if (node.type === 'link' || node.type === 'linkReference') return SKIP;
    if (node.type !== 'wikiLink') return;
    const title = titleOf(node.value);
    const id = legacy.get(title);
    if (id !== undefined && !unresolved.has(title)) targets.set(title, id);
  });
  return targets;
}

/** 元の Markdown のうち、添付へのリンク先だけを差し替える範囲。裸の URL はリンク記法に変える。 */
export interface AttachmentLink {
  id: string;
  url: string;
  range: { from: number; to: number; bare: boolean } | null;
}

export function attachmentLinks(markdown: string, origin: string): AttachmentLink[] {
  const tree = noteParser(markdown).parse(markdown);
  const links: AttachmentLink[] = [];
  visit(tree, (node) => {
    if (node.type !== 'link' && node.type !== 'image' && node.type !== 'definition') return;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (!node.url.includes('/files/')) return;
    const url = URL.parse(node.url, origin);
    if (!url || url.origin !== origin || url.username || url.password) return;
    const id = FILE_PATH.exec(url.pathname)?.[1];
    if (!id) return;
    // 書き換える範囲を確定できないときも、同梱しなかった URL を呼び出し元に返す。
    const link: AttachmentLink = { id, url: url.href, range: null };
    links.push(link);
    if (start === undefined || end === undefined) return;
    const source = markdown.slice(start, end);
    const bare = node.type === 'link' && !source.startsWith('[');
    if (bare) {
      link.range = { from: start, to: end, bare };
      return;
    }
    const marker = node.type === 'definition' ? ']:' : '](';
    const labelEnd = node.type === 'link' ? node.children.at(-1)?.position?.end.offset : undefined;
    const at = source.indexOf(marker, (labelEnd ?? start) - start);
    if (at < 0) return;
    const prefix = /^\s*<?/.exec(source.slice(at + 2))?.[0] ?? '';
    const from = start + at + 2 + prefix.length;
    const length = sourceLength(markdown.slice(from, end), node.url);
    if (length < 0) return;
    link.range = { from, to: from + length, bare };
  });
  return links.sort((a, b) => (a.range?.from ?? -1) - (b.range?.from ?? -1));
}

const emptyCollected = (): Collected => ({
  links: [],
  excerpt: '',
  linkContexts: new Map(),
  mentions: [],
  mentionedUsers: new Map(),
  afterNumbers: new Set(),
});

/** 本文を、このサービスの記法で読んで無害化した HTML の木にするまで */
function noteTree(options: RenderOptions, collected: Collected) {
  return noteParser()
    .use(remarkEscapedMarks)
    .use(remarkUrlSchemes)
    .use(remarkWikiLinks(options, collected))
    .use(remarkNumberLinks(options, collected))
    .use(remarkMentions(options, collected))
    .use(remarkRestoreMarks)
    .use(remarkCodeFilename)
    .use(remarkImageCaptions)
    .use(remarkVideoCodes)
    .use(remarkHtmlAsText)
    .use(remarkLineBreaks)
    .use(remarkExpansionGuard)
    .use(remarkRehype)
    .use(rehypeSanitize, schema);
}

/**
 * 本文の段落（原文の順）と、そのまま画面に出る所と、画面に出る文字。公開するときと同じ読み方で、画面と違う所を文字と見なさない。
 * リンク先は解決しない（どこが文字かは、リンク先の有無によらない）
 */
export function textBlocks(markdown: string): { blocks: TextBlock[]; shown: ShownPart[] } {
  const headings: Heading[] = [];
  const kept = new Map();
  const note = noteTree({}, emptyCollected())
    .use(rehypeHeadingAnchors(headings))
    .use(remarkKeepChildren, kept);
  const tree = note.parse(markdown);
  const { paragraphs, shown } = paragraphsIn(tree, markdown, kept);
  // 見出しの文字は、公開するときと同じ手順で見出しだけを変換して読む。参照の形のリンクと画像には定義が要る
  const parts = tree.children.filter(({ type }) => type === 'heading' || type === 'definition');
  note.runSync({ ...tree, children: parts });
  let next = 0;
  const blocks = paragraphs.map((paragraph) => {
    while ((headings[next]?.offset ?? Number.POSITIVE_INFINITY) < paragraph.range.start) next++;
    const heading = headings[next - 1]?.text ?? '';
    return { heading: heading.trim() === '' ? null : heading, ...paragraph };
  });
  return { blocks, shown };
}

export async function renderNote(
  markdown: string,
  options: RenderOptions = {},
): Promise<RenderResult> {
  const collected = emptyCollected();
  const headings: Heading[] = [];
  const file = await noteTree(options, collected)
    .use(rehypeNoteLinks(collected))
    .use(rehypeHeadingAnchors(headings))
    .use(rehypeBareLinkSlots)
    .use(rehypeFileSlots(options, markdown))
    .use(rehypeFileImages(options))
    .use(rehypeTextContexts(headings, collected))
    .use(rehypeLinkPreviewSlots)
    .use(rehypeExternalImages)
    .use(rehypeMathMacroGuard)
    // 数式は KaTeX で描く。リンクやクラスを足す命令は使わせず（trust は既定の false）、誤りは文字のまま危険の色で出す
    .use(rehypeKatex, {
      strict: 'ignore',
      // 大きさは 20em まで。展開の回数は KaTeX の既定の上限（1000 回）のまま
      maxSize: 20,
      errorColor: 'var(--color-danger)',
    })
    .use(rehypeMathSources)
    // 図（```mermaid）は色付けとコピーのボタンより先に SVG にする
    .use(rehypeMermaid)
    // 言語を書いたコードだけを色付けする（言語の推測はしない）。色はクラス（hljs-*）で付け、画面の CSS が決める
    .use(rehypeHighlight, { detect: false, languages: CODE_LANGUAGES })
    .use(rehypeCodeBlocks)
    .use(rehypePrefixIds(options.idPrefix ?? ''))
    .use(rehypeSizeGuard)
    .use(rehypeStringify)
    .process(markdown);
  const html = String(file);
  if (html.length > HTML_MAX_LENGTH) throw new HtmlTooLargeError();
  const { links, excerpt, linkContexts, mentions } = collected;
  return { html, links, headings, excerpt, linkContexts, mentions };
}
