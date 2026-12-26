import { fromMarkdown } from 'mdast-util-from-markdown';
import type { Construct, Effects, Extension } from 'micromark-util-types';
import { describe, expect, it } from 'vitest';
import { mathTextSyntax } from './math-text.ts';

/** `$…$` を読む字句解析が読み進めた文字の数（effects.consume を呼んだ回数）を数える */
function consumed(markdown: string): number {
  let count = 0;
  const counting = (construct: Construct): Construct => ({
    ...construct,
    tokenize(effects, ok, nok) {
      const counted: Effects = {
        ...effects,
        consume(code) {
          count++;
          effects.consume(code);
        },
      };
      return construct.tokenize.call(this, counted, ok, nok);
    },
  });
  const constructs = Object.values(mathTextSyntax.text ?? {}).flat() as Construct[];
  const extension: Extension = { text: { 36: constructs.map(counting) } };
  fromMarkdown(markdown, { extensions: [extension] });
  return count;
}

describe('文の中の $…$ を読む手間', () => {
  it('閉じにならない $ が並んでも、読み進める文字の数は本文の長さに比例する', () => {
    for (const unit of ['$1', '$10, ', '$a ']) {
      const markdown = unit.repeat(2000);
      expect(consumed(markdown), unit).toBeLessThanOrEqual(markdown.length * 2);
    }
  });
});
