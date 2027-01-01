import type { Root as MdastRoot, Text } from 'mdast';
import type { CompileContext, Extension, Token } from 'mdast-util-from-markdown';
import type { Processor } from 'unified';
import { visit } from 'unist-util-visit';

/**
 * `\@`・`\#` と逃がした記号を、@ユーザー名・#番号 の始まりに読ませない（[[タイトル]] は wiki-link.ts が原文から読む）。
 *
 * これらの記法は Markdown の木の文字から読むが、木には逃がしを解いた文字だけが残り、逃がしたかどうかが分からない。
 * そこで、逃がした記号を、読み終えるまで本文に現れない文字（Unicode の非文字）に替えておき、あとで戻す
 */
const MARKS: Record<string, string> = { '@': '\uFDD0', '#': '\uFDD1' };
const ORIGINALS = new Map(Object.entries(MARKS).map(([mark, stand]) => [stand, mark]));

/** 替えておいた記号を戻す */
export const restoreMarks = (text: string): string =>
  text.replace(/[\uFDD0\uFDD1]/g, (stand) => ORIGINALS.get(stand) ?? stand);

const fromMarkdown: Extension = {
  exit: {
    // 組み込みの処理（文字の節の終わりに足して閉じる）と同じで、足す文字だけを替える
    characterEscapeValue(this: CompileContext, token: Token) {
      const text = this.stack.pop() as Text;
      const mark = this.sliceSerialize(token);
      text.value += MARKS[mark] ?? mark;
      if (text.position) {
        const { line, column, offset } = token.end;
        text.position.end = { line, column, offset };
      }
    },
  },
};

/** 逃がした記号を替えて読む。記法を読まない所（リンクの行き先と題、コードの言語、画像の説明）では、すぐに戻す */
export function remarkEscapedMarks(this: Processor) {
  const data = this.data();
  data.fromMarkdownExtensions ??= [];
  data.fromMarkdownExtensions.push(fromMarkdown);
  return (tree: MdastRoot) => {
    visit(tree, (node) => {
      if ('url' in node) node.url = restoreMarks(node.url);
      if ('title' in node && node.title) node.title = restoreMarks(node.title);
      if ('alt' in node && node.alt) node.alt = restoreMarks(node.alt);
      if (node.type === 'code') {
        if (node.lang) node.lang = restoreMarks(node.lang);
        if (node.meta) node.meta = restoreMarks(node.meta);
      }
    });
  };
}

/** 替えておいた記号を、本文の文字に戻す */
export function remarkRestoreMarks() {
  return (tree: MdastRoot) => {
    visit(tree, 'text', (node) => {
      node.value = restoreMarks(node.value);
    });
  };
}
