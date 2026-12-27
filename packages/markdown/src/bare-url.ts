import { BARE_URL_BREAK, bareUrlBeforeCjk } from '@knowledge/contract';
import type { Root as MdastRoot, Paragraph, PhrasingContent, Text } from 'mdast';
import {
  asciiAlpha,
  markdownLineEndingOrSpace,
  unicodePunctuation,
} from 'micromark-util-character';
import { decodeString } from 'micromark-util-decode-string';
import { codes } from 'micromark-util-symbol';
import type {
  Code,
  Construct,
  Event,
  Extension,
  State,
  TokenizeContext,
  Tokenizer,
} from 'micromark-util-types';
import type { Processor } from 'unified';
import { SKIP, visit } from 'unist-util-visit';

/**
 * 文字のまま書いた URL のすぐ後ろに日本語が続くとき（「詳細はhttps://example.com/a。」）、URL だけをリンクにする。
 *
 * GFM の自動リンクは空白か < までを URL と読むので、続く文まで行き先に入って開けない。終わらせる所は契約の bareUrlBeforeCjk が正本で、
 * 日本語が続かない URL は GFM の読み方のままにする。出す字句も GFM と同じ（literalAutolink）なので、木にするのは remark-gfm に任せる。
 */
declare module 'micromark-util-types' {
  interface TokenTypeMap {
    literalAutolink: 'literalAutolink';
    literalAutolinkHttp: 'literalAutolinkHttp';
    literalAutolinkWww: 'literalAutolinkWww';
  }
  interface Token {
    _gfmAutolinkLiteralWalkedInto?: boolean | undefined;
  }
}

const http: Construct = {
  name: 'bareUrlHttp',
  previous: (code) => !asciiAlpha(code),
  tokenize: tokenizeBareUrl('literalAutolinkHttp'),
};
/** www. の前に置けるのは、行の頭・空白・GFM と同じ記号と、ASCII でない約物（「（」「、」など） */
const www: Construct = {
  name: 'bareUrlWww',
  previous: (code) =>
    code === codes.eof ||
    markdownLineEndingOrSpace(code) ||
    '(*_[]~'.includes(String.fromCharCode(code)) ||
    (code > codes.del && unicodePunctuation(code)),
  tokenize: tokenizeBareUrl('literalAutolinkWww'),
};

const bareUrlSyntax: Extension = {
  text: {
    [codes.uppercaseH]: http,
    [codes.lowercaseH]: http,
    [codes.uppercaseW]: www,
    [codes.lowercaseW]: www,
  },
};

/** いちばん長い頭（https://）の長さ */
const PREFIX_LENGTH = 8;
const PREFIX = /^(?:https?:\/\/|www\.)/i;

/**
 * events の before 番目の手前までで、閉じていない [ の中か。GFM と同じく、リンクの文字かもしれない所では URL を読まない（リンクにならなければ、木にしたあとで linkUrls が読む）。
 * ここまでに閉じていない [ がないと分かった字句には GFM と共通の印を付け、URL ごとに頭から見直さない
 */
function insideLabel(events: Event[], before: number): boolean {
  for (let i = before - 1; i >= 0; i--) {
    const token = events[i]?.[1];
    if ((token?.type === 'labelLink' || token?.type === 'labelImage') && !token._balanced) {
      return true;
    }
    if (token?._gfmAutolinkLiteralWalkedInto) break;
  }
  const last = events[before - 1]?.[1];
  if (last !== undefined) last._gfmAutolinkLiteralWalkedInto = true;
  return false;
}

function tokenizeBareUrl(type: 'literalAutolinkHttp' | 'literalAutolinkWww'): Tokenizer {
  return function (this: TokenizeContext, effects, ok, nok) {
    const { events } = this;
    const before = events.length;
    /** URL と読む文字の残り */
    let left = 0;
    /** 空白か < か BARE_URL_BREAK までを先に読んで、URL の長さを決める */
    const measure: Construct = { partial: true, tokenize: tokenizeMeasure };
    return start;

    function tokenizeMeasure(lookahead: Parameters<Tokenizer>[0], found: State, missing: State) {
      let text = '';
      let domainRead = false;
      return read;

      function read(code: Code): State | undefined {
        const char = code === codes.eof || code < 0 ? '' : String.fromCharCode(code);
        if (char === '' || /[\s<]/.test(char) || BARE_URL_BREAK.test(char)) {
          left = bareUrlBeforeCjk(text + char)?.length ?? 0;
          return left === 0 || insideLabel(events, before) ? missing(code) : found(code);
        }
        // URL の頭でないものと、ドメインが URL にならないものは、続きを読まずにやめる（URL の形の並びで、手間が長さの 2 乗にならないように）
        if (text.length === PREFIX_LENGTH && !PREFIX.test(text)) return missing(code);
        if (!domainRead && text.length >= PREFIX_LENGTH && !/[\w.-]/.test(char)) {
          if (bareUrlBeforeCjk(`${text}。`) === undefined) return missing(code);
          domainRead = true;
        }
        text += char;
        lookahead.consume(code);
        return read;
      }
    }

    function start(code: Code): State | undefined {
      effects.enter('literalAutolink');
      effects.enter(type);
      return effects.check(measure, inside, nok)(code);
    }

    function inside(code: Code): State | undefined {
      if (left > 0) {
        left--;
        effects.consume(code);
        return inside;
      }
      effects.exit(type);
      effects.exit('literalAutolink');
      return ok(code);
    }
  };
}

/** 文字の中の、URL とその後ろの 1 文字。GFM と同じく、文字か数字のすぐあとからは始めない */
const URL_IN_TEXT = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:https?://|www\.)(?:(?!${BARE_URL_BREAK.source})[^\s<])*(?:${BARE_URL_BREAK.source})?`,
  'giu',
);

/** パーサーが読んだ文字列に対応する原文の長さ。文字参照とエスケープを途中で切らない。 */
export function sourceLength(raw: string, text: string): number {
  const encoded = /\\[^\r\n]|&(?:#\d{1,7}|#x[\da-f]{1,6}|[\da-z]{1,31});/iy;
  let at = 0;
  for (let i = 0; i < text.length; ) {
    // 段落内の改行の前後では、パーサーが行末の空白や引用・リストの行頭を除く。
    if (text[i] === '\n' || text[i] === '\r') {
      while (raw[at] === ' ' || raw[at] === '\t') at++;
      if (raw[at] === text[i]) {
        at++;
        i++;
        if (raw[at - 1] !== '\r' || raw[at] !== '\n') {
          while (raw[at] === ' ' || raw[at] === '\t' || raw[at] === '>') at++;
        }
        continue;
      }
    }
    encoded.lastIndex = at;
    const token = encoded.exec(raw)?.[0];
    const decoded = token && decodeString(token);
    if (token && decoded && decoded !== token) {
      if (!text.startsWith(decoded, i)) return -1;
      at += token.length;
      i += decoded.length;
    } else {
      if (raw[at] !== text[i]) return -1;
      at++;
      i++;
    }
  }
  return at;
}

/** 文字を、日本語の手前までの URL のリンクと、ほかの文字に分ける */
function splitUrls(node: Text, source?: string): PhrasingContent[] {
  const parts: PhrasingContent[] = [];
  let last = 0;
  let cursor = node.position?.start;
  const end = node.position?.end.offset;
  for (const m of node.value.matchAll(URL_IN_TEXT)) {
    const url = bareUrlBeforeCjk(m[0]);
    if (url === undefined) continue;
    if (m.index > last) parts.push({ type: 'text', value: node.value.slice(last, m.index) });
    // URL の直前の文字参照や改行で node.value と原文の長さが違う場合がある。
    // 書き出し時だけ、元のテキストの範囲内で URL の位置を原文から求める。
    let position: Text['position'];
    if (source && cursor?.offset !== undefined && end !== undefined) {
      const raw = source.slice(cursor.offset, end);
      const at = sourceLength(raw, node.value.slice(last, m.index));
      const length = at < 0 ? -1 : sourceLength(raw.slice(at), url);
      if (length >= 0) {
        const lines = raw.slice(0, at).split(/\r\n?|\n/);
        const line: number = cursor.line + lines.length - 1;
        const column: number =
          (lines.length === 1 ? cursor.column : 1) + (lines.at(-1)?.length ?? 0);
        const offset: number = cursor.offset + at;
        cursor = { line, column: column + length, offset: offset + length };
        position = { start: { line, column, offset }, end: cursor };
      } else cursor = undefined;
    }
    parts.push({
      type: 'link',
      position,
      url: /^www/i.test(url) ? `http://${url}` : url,
      children: [{ type: 'text', value: url }],
    });
    last = m.index + url.length;
  }
  if (last === 0) return [node];
  if (last < node.value.length) parts.push({ type: 'text', value: node.value.slice(last) });
  return parts;
}

/** 字句として読まなかった URL（リンクにならなかった [ ] の中）も、日本語の手前までのリンクにする。remark-gfm が残りを読む前に行う */
function linkUrls(tree: MdastRoot, source?: string) {
  visit(tree, (node) => {
    if (node.type === 'link' || node.type === 'linkReference') return SKIP;
    if (!('children' in node)) return;
    const parent = node as Paragraph;
    parent.children = parent.children.flatMap((child) =>
      child.type === 'text' ? splitUrls(child, source) : [child],
    );
  });
}

export function remarkBareUrls(this: Processor, options?: { source?: string }) {
  const data = this.data();
  // 字句は後に足したものから、木の直しは先に足したものから順に使われる
  data.micromarkExtensions ??= [];
  data.micromarkExtensions.push(bareUrlSyntax);
  data.fromMarkdownExtensions ??= [];
  data.fromMarkdownExtensions.unshift({ transforms: [(tree) => linkUrls(tree, options?.source)] });
}
