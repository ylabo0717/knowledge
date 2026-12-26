import { linkDestinationReader, WIKILINK_TITLE } from '@knowledge/contract';
import type { Literal } from 'mdast';
import type { CompileContext, Token } from 'mdast-util-from-markdown';
import { markdownLineEnding } from 'micromark-util-character';
import { decodeString } from 'micromark-util-decode-string';
import { codes } from 'micromark-util-symbol';
import type { Code, Construct, Extension, State, Tokenizer } from 'micromark-util-types';
import type { Processor } from 'unified';

/**
 * [[タイトル]] を、Markdown のほかの記法より先に 1 つの節として読む。
 *
 * ほかの記法を読んだあとの文字から探すと、題の中の記号（`[[__init__ の説明]]`・`[[Array<string> の使い方]]`・`[[第1回 [社内] 勉強会]]`）が
 * 強調・HTML・リンクと読まれて、題が欠けるかリンクにならない。題に書ける形は契約の WIKILINK_TITLE が正本。
 * 行き先の付いた [[文字]](URL) は、これまでどおり文字に角かっこのあるふつうのリンクと読む。
 */
declare module 'micromark-util-types' {
  interface TokenTypeMap {
    wikiLink: 'wikiLink';
  }
}

/** [[タイトル]]。value は書いたままの文字（[[ と ]] を含む） */
export interface WikiLink extends Literal {
  type: 'wikiLink';
}

declare module 'mdast' {
  interface PhrasingContentMap {
    wikiLink: WikiLink;
  }
  interface RootContentMap {
    wikiLink: WikiLink;
  }
}

const TITLE = new RegExp(`^${WIKILINK_TITLE}$`);

const wikiLink: Construct = { name: 'wikiLink', tokenize: tokenizeWikiLink };
const destination: Construct = { partial: true, tokenize: tokenizeDestination };
/** ![[タイトル]] の ! 。画像の始まり（![）と読まれて [[ が分かれないよう、文字にする */
const mark: Construct = { name: 'markBeforeWikiLink', tokenize: tokenizeMark };

const wikiLinkSyntax: Extension = {
  text: { [codes.leftSquareBracket]: wikiLink, [codes.exclamationMark]: mark },
};

function tokenizeWikiLink(effects: Parameters<Tokenizer>[0], ok: State, nok: State) {
  let title = '';
  let inBrackets = false;
  return start;

  function start(code: Code): State | undefined {
    if (code !== codes.leftSquareBracket) return nok(code);
    effects.enter('wikiLink');
    effects.consume(code);
    return open;
  }

  function open(code: Code): State | undefined {
    if (code !== codes.leftSquareBracket) return nok(code);
    effects.consume(code);
    return inside;
  }

  function inside(code: Code): State | undefined {
    if (code === codes.eof || markdownLineEnding(code)) return nok(code);
    if (code === codes.rightSquareBracket && !inBrackets) {
      effects.consume(code);
      return close;
    }
    if (code === codes.leftSquareBracket) {
      // 次の [[ まで来たら題ではない。ここでやめるので、[[ が大量に並んでも手間は本文の長さに比例する
      if (inBrackets) return nok(code);
      inBrackets = true;
    }
    if (code === codes.rightSquareBracket) inBrackets = false;
    return add(code, code === codes.backslash ? escaped : inside);
  }

  function escaped(code: Code): State | undefined {
    return code === codes.eof || markdownLineEnding(code) ? nok(code) : add(code, inside);
  }

  function add(code: NonNullable<Code>, next: State): State {
    // タブは負の番号で届く
    title += code < 0 ? ' ' : String.fromCharCode(code);
    effects.consume(code);
    return next;
  }

  function close(code: Code): State | undefined {
    if (code !== codes.rightSquareBracket || title.trim() === '' || !TITLE.test(title)) {
      return nok(code);
    }
    effects.consume(code);
    effects.exit('wikiLink');
    return after;
  }

  function after(code: Code): State | undefined {
    return code === codes.leftParenthesis ? effects.check(destination, nok, ok)(code) : ok(code);
  }
}

function tokenizeDestination(effects: Parameters<Tokenizer>[0], ok: State, nok: State) {
  const read = linkDestinationReader();
  return start;

  function start(code: Code): State | undefined {
    effects.enter('data');
    effects.consume(code);
    return inside;
  }

  function inside(code: Code): State | undefined {
    const char =
      code === codes.eof
        ? ''
        : code < 0
          ? markdownLineEnding(code)
            ? '\n'
            : ' '
          : String.fromCharCode(code);
    const found = read(char);
    if (found === false) return nok(code);
    effects.consume(code);
    if (found === undefined) return inside;
    effects.exit('data');
    return ok;
  }
}

function tokenizeMark(effects: Parameters<Tokenizer>[0], ok: State, nok: State) {
  return (code: Code): State | undefined => {
    effects.enter('data');
    effects.consume(code);
    effects.exit('data');
    return effects.check(wikiLink, ok, nok);
  };
}

/** [[タイトル]] に書かれたタイトル。逃がしと文字参照を解き、前後の空白を除く。空ならどのノートも指さない */
export const titleOf = (raw: string): string => decodeString(raw.slice(2, -2)).trim();

export function remarkWikiLinkSyntax(this: Processor) {
  const data = this.data();
  data.micromarkExtensions ??= [];
  data.micromarkExtensions.push(wikiLinkSyntax);
  data.fromMarkdownExtensions ??= [];
  data.fromMarkdownExtensions.push({
    enter: {
      wikiLink(this: CompileContext, token: Token) {
        this.enter({ type: 'wikiLink', value: this.sliceSerialize(token) }, token);
      },
    },
    exit: {
      wikiLink(this: CompileContext, token: Token) {
        this.exit(token);
      },
    },
  });
}
