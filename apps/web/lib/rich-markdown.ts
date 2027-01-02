import { BARE_URL_BREAK, bareUrlBeforeCjk } from '@knowledge/contract';
import { fromDom } from 'hast-util-from-dom';
import { defaultHandlers, type Handle, toMdast } from 'hast-util-to-mdast';
import type { InlineCode, Link, Nodes, PhrasingContent, Root, Text } from 'mdast';
import { gfmTableToMarkdown } from 'mdast-util-gfm-table';
import { gfmTaskListItemToMarkdown } from 'mdast-util-gfm-task-list-item';
import {
  type Info,
  type Options,
  type State,
  type Handle as ToMarkdownHandle,
  toMarkdown,
} from 'mdast-util-to-markdown';
import { settleHtml } from './rich-html';
import { bareUrl, type Emphasized, escapeLine, settleLines } from './rich-phrasing';
import { linkDestination } from './text-paste';

/**
 * 貼り付けた書式つきの文章（text/html）を Markdown にする。
 * HTML の木を整え（lib/rich-html.ts）、Markdown の木に変え、強調の記号の場所と逃がす文字を決めてから書き出す。
 * 公開の変換（packages/markdown）で同じ構造に戻り、文字がこのサービスの記法に化けないことは、テストが公開の変換そのもので確かめる。
 * turndown は小さいが、表のセルの | を二重に逃がして表が崩れる、<script> などの文字が公開すると消える、段落を包むリンクがおかしくなる、という誤りがあったので使わない。
 * 変換の道具が大きいので、書く画面が開いたあとに読み込む（app/notes/markdown-editor.tsx）
 */

declare module 'mdast' {
  interface InlineCodeData {
    /** 文の中の数式（$…$）。value は TeX */
    math?: boolean;
  }
}

/** 変換した Markdown。inline は、段落 1 つに収まって行の中に入れられるか */
export interface RichText {
  markdown: string;
  inline: boolean;
  /** 行の中に入れるもので、数式（$…$）の閉じる $ で終わるか。文字の $ と見分けられるのは、木を持つここだけ */
  endsInMath: boolean;
}

/**
 * 変換する HTML の上限（文字の数と要素の数）。画面を固まらせないよう、超えたら変えずに文字のまま貼らせる。
 * 長い記事や、数十ページの Word の文書は収まる
 */
const HTML_MAX_LENGTH = 2_000_000;
const HTML_MAX_ELEMENTS = 20_000;
/** 変換した木の深さの上限。引用とリストの入れ子は、行ごとに深さの分の記号か字下げを書くので、深いと書く量がふくらむ */
const TREE_MAX_DEPTH = 50;

/** 表計算ソフトの範囲。「表にする」の案内（lib/paste-commands.ts）を出せなければ、文字のまま貼る */
const SHEET = /urn:schemas-microsoft-com:office:excel|<google-sheets-html-origin/i;

/** コードブロック。ファイル名（rich-html.ts が付ける）は、言語のあとに「:」で続ける */
const pre: Handle = (state, node) => {
  const code = defaultHandlers.pre(state, node);
  const { dataFilename } = node.properties;
  if (typeof dataFilename === 'string') code.lang = `${code.lang ?? ''}:${dataFilename}`;
  return code;
};

/** 整えた HTML を Markdown の木にする。下線は文字だけにし、蛍光ペンは太字で示す */
const treeOf = (body: HTMLElement): Root =>
  toMdast(fromDom(body), {
    // Word の条件付きコメントなど
    nodeHandlers: { comment: () => undefined },
    handlers: {
      pre,
      u: (state, node) => state.all(node),
      mark: defaultHandlers.strong,
      'tex-math': (_state, { children: [tex] }) => ({
        type: 'inlineCode',
        value: tex?.type === 'text' ? tex.value : '',
        data: { math: true },
      }),
    },
  }) as Root;

const depthOf = (node: Nodes): number =>
  'children' in node
    ? 1 + node.children.reduce((deepest, child) => Math.max(deepest, depthOf(child)), 0)
    : 0;

/** 意味のある構造があるか。段落・改行・URL をそのまま書いたリンクだけなら、文字のまま貼るのと変わらない */
function structured(tree: Root): boolean {
  const plain = (node: PhrasingContent) =>
    node.type === 'text' ||
    node.type === 'break' ||
    (node.type === 'link' && bareUrl(node) !== null);
  return tree.children.some((node) => node.type !== 'paragraph' || !node.children.every(plain));
}

/** Markdown の原文にだけ現れる書き方。見出し・コードブロックの囲み・太字・リンク */
const SOURCE = /^#{1,6} .+$|^(?:```|~~~).*$|\*\*[^*\n]+\*\*|\[[^[\]\n]*\]\([^()\s]+\)/gm;
/** HTML の文字と照らし合わせる、書き方の数の上限。原文なら、初めのいくつかで見分けられる */
const SOURCE_MARKS = 100;

/**
 * 一緒に運ばれた文字（text/plain）が、もう Markdown の原文か。そのまま貼れば書式が残り、HTML から変えると二重に逃がす。
 * HTML の文字にも同じ書き方があれば（コードの中の「# 注釈」など）、原文ではなく本文の文字
 */
function isMarkdownSource(text: string, body: HTMLElement): boolean {
  const squash = (value: string) => value.replace(/\s+/g, ' ');
  const matches = [...text.matchAll(SOURCE)].slice(0, SOURCE_MARKS);
  if (matches.length === 0) return false;
  const shown = squash(body.textContent);
  return matches.some(([mark]) => !shown.includes(squash(mark).trim()));
}

/**
 * URL をそのまま書いたリンクが、囲まなくても、前後の文字を巻き込まずに終わりまで自動のリンクと読まれるか。日本語を含む URL は、
 * 公開の変換がその手前で終わらせる
 */
function readsAlone(bare: string, url: string, { before, after }: Info): boolean {
  const www = /^www/i.test(bare);
  return (
    !(www ? /[\p{L}\p{N}*~]$/u : /[A-Za-z*~]$/).test(before) &&
    (/^(?:[\s<]|$)/.test(after) || (www && BARE_URL_BREAK.test(after))) &&
    /[\p{L}\p{N}/]$/u.test(bare) &&
    (/^mailto:/i.test(url) ? !BARE_URL_BREAK.test(bare) : bareUrlBeforeCjk(`${bare}。`) === bare)
  );
}

/** リンク。URL をそのまま書いたものは、囲まずに読まれるときだけそのまま書き、ほかは < > で囲む。www. で始まる URL は < > で囲めないので、文字と行き先を分けて書く */
const link: ToMarkdownHandle = (node: Link, _parent, state: State, info: Info) => {
  const bare = bareUrl(node);
  const alone = bare !== null && readsAlone(bare, node.url, info);
  if (bare === null || (!alone && /^www/i.test(bare))) {
    const label = state.containerPhrasing(node, { ...info, before: '[', after: ']' });
    // 行き先の &lt; なども文字参照と読まれるので、& を逃がす
    const url = node.url.replace(/&(?=#?\w+;)/g, '&amp;');
    if (!node.title) return `[${label}](${linkDestination(url)})`;
    const exit = state.enter('titleQuote');
    const title = state.safe(node.title, { ...info, before: '"', after: '"' });
    exit();
    return `[${label}](${linkDestination(url)} "${title}")`;
  }
  return alone ? bare : `<${bare}>`;
};

/** $…$ で囲めない TeX。中の $ で数式が終わったり、端の空白で数式と読まれなかったりする */
const NOT_INLINE_MATH = /^$|^\s|\s$|[$\n]/;

const table = gfmTableToMarkdown({ tablePipeAlign: false, tableCellPadding: true });

/** GFM の表のセルは 1 行なので、セルの中の改行は <br> で書く。write は、1 行ずつの書き方 */
const cellLines = (value: string, state: State, write = (line: string) => line) =>
  state.stack.includes('tableCell') ? value.split('\n').map(write).join('<br>') : write(value);

/** 強調。記号の場所は settleEmphasis が決めてあるので、そのまま囲む（書き出しの道具は、合わないと隣の文字を文字参照にして読みにくくする） */
const emphasis =
  (mark: string): ToMarkdownHandle =>
  (node: Emphasized, _parent, state: State, info: Info) =>
    mark + state.containerPhrasing(node, { ...info, before: mark, after: mark }) + mark;

/** 書き出し方。書く画面の書式のツールバーと「表にする」が書く形（- の箇条書き、| --- | の区切り）にそろえる */
const MARKDOWN: Options = {
  bullet: '-',
  rule: '-',
  listItemIndent: 'one',
  extensions: [table, gfmTaskListItemToMarkdown()],
  handlers: {
    text: (node: Text, _parent, state: State) => cellLines(node.value, state),
    link,
    strong: emphasis('**'),
    emphasis: emphasis('*'),
    delete: emphasis('~~'),
    // 閉じる $ のすぐ後ろが数字か $ だと、公開の変換は数式の終わりと読まないので、空白で離す
    inlineCode: (node: InlineCode, parent, state: State, info: Info) =>
      node.data?.math &&
      !NOT_INLINE_MATH.test(node.value) &&
      // 表のセルでは | が列の区切りになる
      !(state.stack.includes('tableCell') && node.value.includes('|'))
        ? `$${node.value}$${/^[\d$]/.test(info.after) ? ' ' : ''}`
        : cellLines(node.value, state, (value) =>
            value === ''
              ? ''
              : (table.handlers?.inlineCode?.({ ...node, value }, parent, state, info) ?? ''),
          ),
    table: (node, parent, state: State, info: Info) =>
      (table.handlers?.table?.(node, parent, state, info) ?? '').replace(/\n.*/, (divider) =>
        divider.replaceAll('-', '---'),
      ),
  },
};

/**
 * 貼り付けた HTML を Markdown にする。text は一緒に運ばれた文字、origin はこのサービスのオリジン。
 * 文字のまま貼るほうがよいもの（意味のある構造がない・コードのエディターから・もう Markdown の原文・大きすぎる）は null
 */
export function richMarkdown(html: string, text: string, origin: string): RichText | null {
  if (html.length > HTML_MAX_LENGTH || SHEET.test(html)) return null;
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  if (body.getElementsByTagName('*').length > HTML_MAX_ELEMENTS) return null;
  // コードのエディターには、全体を色だけの付いた pre で包んで運ぶものがある。Web のコードブロックは、中に code を持つか、クラスを持つ
  const [only, ...rest] = body.children;
  if (only?.matches('pre:not([class], :has(code))') && rest.length === 0) return null;
  if (isMarkdownSource(text, body)) return null;

  settleHtml(body, origin);
  const tree = treeOf(body);
  if (!structured(tree) || depthOf(tree) > TREE_MAX_DEPTH) return null;
  // 段落 1 つなら文の途中に貼るので、すぐ前後に文字が続いても強調と読まれるようにする
  const inline = tree.children.length === 1 && tree.children[0]?.type === 'paragraph';
  const lines = settleLines(tree, inline ? 'letter' : 'space');
  const [first, ...others] = tree.children;
  if (first === undefined) return null;
  // コードブロックの 1 行だけをコピーしたもの。コマンドを文の中かコードの中に貼ることが多い
  if (first.type === 'code' && others.length === 0 && !first.value.includes('\n')) return null;

  for (const line of lines) escapeLine(line);
  const markdown = toMarkdown(tree, MARKDOWN).replace(/(?<!\n)\n+$/, '');
  if (first.type !== 'paragraph' || !inline) return { markdown, inline, endsInMath: false };
  // 前後の語との間の空白を保つ
  const [lead = ''] = /^[ \t]*/.exec(text) ?? [];
  const [trail = ''] = /(?<![ \t])[ \t]*$/.exec(text) ?? [];
  const last = first.children.at(-1);
  const endsInMath =
    trail === '' &&
    last?.type === 'inlineCode' &&
    last.data?.math === true &&
    markdown.endsWith('$');
  return { markdown: lead + markdown + trail, inline, endsInMath };
}
