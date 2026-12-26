/// <reference types="micromark-extension-math" />
// 字句の名前（mathText など）の型は remark-math の字句解析から借りる
import { markdownLineEnding, markdownLineEndingOrSpace } from 'micromark-util-character';
import { codes } from 'micromark-util-symbol';
import type {
  Code,
  Construct,
  Extension,
  State,
  TokenizeContext,
  Tokenizer,
} from 'micromark-util-types';
import type { Processor } from 'unified';

/**
 * 文の中の `$…$` を数式として読む（Pandoc と同じ決まり）。
 *
 * - 開きの `$` の直後と閉じの `$` の直前は空白でない
 * - 閉じの `$` の直後は数字でない
 * - 中に `$` を含まない（`\$` は除く）。閉じにならない `$` に当たったら数式でない（「$5 と $\pi$」の `$5 と ` を数式にしない）
 *
 * remark-math の既定（singleDollarTextMath）は同じ段落の `$` を 2 つ見つければ数式にするので、
 * 「$5 と $10」「$HOME と $PATH」が数式になり、間のリンクも抜け落ちる。そこで remark-math では
 * `$$…$$` だけを読ませ、`$` 1 つの数式はここで読む。出す字句は remark-math と同じ（mathText）なので、
 * 木にするのは remark-math（mdast-util-math）に任せる。
 */
const mathText: Construct = {
  name: 'dollarMathText',
  tokenize: tokenizeMathText,
  previous,
};

const closing: Construct = { tokenize: tokenizeClosing, partial: true };

export const mathTextSyntax: Extension = { text: { [codes.dollarSign]: mathText } };

function previous(this: TokenizeContext, code: Code): boolean {
  // `$$` の 2 つめの `$` からは始めない。`\$` は文字の `$`
  return code !== codes.dollarSign || this.events.at(-1)?.[1].type === 'characterEscape';
}

function tokenizeMathText(
  this: TokenizeContext,
  effects: Parameters<Tokenizer>[0],
  ok: State,
  nok: State,
) {
  let previousCode: Code = null;
  return start;

  function start(code: Code): State | undefined {
    effects.enter('mathText');
    effects.enter('mathTextSequence');
    effects.consume(code);
    effects.exit('mathTextSequence');
    return afterOpen;
  }

  function afterOpen(code: Code): State | undefined {
    // `$$` は remark-math が読む。開きの直後の空白は数式でない
    if (code === codes.dollarSign || code === codes.eof || markdownLineEndingOrSpace(code)) {
      return nok(code);
    }
    effects.enter('mathTextData');
    return data(code);
  }

  function data(code: Code): State | undefined {
    if (code === codes.eof) return nok(code);
    if (markdownLineEnding(code)) {
      effects.exit('mathTextData');
      effects.enter('lineEnding');
      effects.consume(code);
      effects.exit('lineEnding');
      previousCode = code;
      return afterLineEnding;
    }
    if (code === codes.dollarSign) {
      // 数式は次の `$` で終わる。閉じにならない `$`（空白の後か、直後が数字か `$`）に当たったら、
      // この `$` で始めたものは数式でないとする。読み進めるのは次の `$` までなので、手間は本文の長さに比例する
      if (markdownLineEndingOrSpace(previousCode)) return nok(code);
      effects.exit('mathTextData');
      return effects.attempt(closing, ok, nok)(code);
    }
    effects.consume(code);
    previousCode = code;
    // `\$` は数式の中の文字の `$` なので、閉じとして見ない
    return code === codes.backslash ? escaped : data;
  }

  function escaped(code: Code): State | undefined {
    if (code === codes.eof || markdownLineEnding(code)) return data(code);
    effects.consume(code);
    previousCode = code;
    return data;
  }

  function afterLineEnding(code: Code): State | undefined {
    if (code === codes.eof || markdownLineEnding(code)) return nok(code);
    effects.enter('mathTextData');
    return data(code);
  }
}

function tokenizeClosing(
  this: TokenizeContext,
  effects: Parameters<Tokenizer>[0],
  ok: State,
  nok: State,
) {
  return start;

  function start(code: Code): State | undefined {
    effects.enter('mathTextSequence');
    effects.consume(code);
    effects.exit('mathTextSequence');
    effects.exit('mathText');
    return after;
  }

  function after(code: Code): State | undefined {
    // 「$5 と$10」の 2 つめのように、直後が数字か `$` なら閉じではない
    if (
      code === codes.dollarSign ||
      (code !== codes.eof && code >= codes.digit0 && code <= codes.digit9)
    ) {
      return nok(code);
    }
    return ok(code);
  }
}

export function remarkMathText(this: Processor) {
  const data = this.data();
  data.micromarkExtensions ??= [];
  data.micromarkExtensions.push(mathTextSyntax);
}
