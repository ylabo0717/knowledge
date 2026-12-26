import type { BlockContent, DefinitionContent, Parent } from 'mdast';
import type {
  CompileContext,
  Extension as FromMarkdownExtension,
  Token,
} from 'mdast-util-from-markdown';
import { factorySpace } from 'micromark-factory-space';
import { asciiAlpha, markdownLineEnding, markdownSpace } from 'micromark-util-character';
import { codes, constants, types } from 'micromark-util-symbol';
import type {
  Code,
  Construct,
  Extension,
  Token as MicromarkToken,
  State,
  TokenizeContext,
  Tokenizer,
} from 'micromark-util-types';
import type { Processor } from 'unified';

/**
 * メッセージとアコーディオンの書き方を読む。
 *
 * ```
 * :::message          （補足）      :::message alert（警告）
 * :::details タイトル （押すと開く）
 * :::
 * ```
 *
 * 外側のコロンを増やすと入れ子にできる（::::details の中に :::message）。知らない名前（:::note など）は
 * 囲みにせず文字のまま残す。micromark-extension-directive の囲み（container）の読み方に倣い、名前のあとを
 * [ラベル]{属性} ではなく行の終わりまでの文字（info）として読む
 */

const NAMES = new Set(['message', 'details']);

declare module 'micromark-util-types' {
  interface TokenTypeMap {
    containerBlock: 'containerBlock';
    containerBlockFence: 'containerBlockFence';
    containerBlockSequence: 'containerBlockSequence';
    containerBlockName: 'containerBlockName';
    containerBlockInfo: 'containerBlockInfo';
    containerBlockContent: 'containerBlockContent';
  }
}

export interface ContainerBlock extends Parent {
  type: 'containerBlock';
  name: string;
  info: string;
  children: (BlockContent | DefinitionContent)[];
}

declare module 'mdast' {
  interface BlockContentMap {
    containerBlock: ContainerBlock;
  }
  interface RootContentMap {
    containerBlock: ContainerBlock;
  }
}

const nonLazyLine: Construct = { tokenize: tokenizeNonLazyLine, partial: true };

const containerBlock: Construct = { tokenize: tokenizeContainerBlock, concrete: true };

function tokenizeContainerBlock(
  this: TokenizeContext,
  effects: Parameters<Tokenizer>[0],
  ok: State,
  nok: State,
): State {
  const self = this;
  const tail = self.events[self.events.length - 1];
  const initialSize =
    tail && tail[1].type === types.linePrefix ? tail[2].sliceSerialize(tail[1], true).length : 0;
  let sizeOpen = 0;
  let name = '';
  let previous: MicromarkToken | undefined;

  return start;

  function start(code: Code): State | undefined {
    effects.enter('containerBlock');
    effects.enter('containerBlockFence');
    effects.enter('containerBlockSequence');
    return sequenceOpen(code);
  }

  function sequenceOpen(code: Code): State | undefined {
    if (code === codes.colon) {
      effects.consume(code);
      sizeOpen++;
      return sequenceOpen;
    }
    if (sizeOpen < constants.codeFencedSequenceSizeMin) return nok(code);
    effects.exit('containerBlockSequence');
    if (!asciiAlpha(code)) return nok(code);
    effects.enter('containerBlockName');
    return nameInside(code);
  }

  function nameInside(code: Code): State | undefined {
    if (asciiAlpha(code)) {
      name += String.fromCharCode(code as number);
      effects.consume(code);
      return nameInside;
    }
    if (!NAMES.has(name)) return nok(code);
    if (code !== codes.eof && !markdownLineEnding(code) && !markdownSpace(code)) return nok(code);
    effects.exit('containerBlockName');
    return factorySpace(effects, infoBefore, types.whitespace)(code);
  }

  function infoBefore(code: Code): State | undefined {
    if (code === codes.eof || markdownLineEnding(code)) return openAfter(code);
    effects.enter('containerBlockInfo');
    return infoInside(code);
  }

  function infoInside(code: Code): State | undefined {
    if (code === codes.eof || markdownLineEnding(code)) {
      effects.exit('containerBlockInfo');
      return openAfter(code);
    }
    effects.consume(code);
    return infoInside;
  }

  function openAfter(code: Code): State | undefined {
    effects.exit('containerBlockFence');
    if (code === codes.eof) return after(code);
    if (self.interrupt) return ok(code);
    return effects.attempt(nonLazyLine, contentStart, after)(code);
  }

  function contentStart(code: Code): State | undefined {
    if (code === codes.eof) return after(code);
    if (markdownLineEnding(code)) {
      return effects.check(nonLazyLine, emptyContentNonLazyLineAfter, after)(code);
    }
    effects.enter('containerBlockContent');
    return lineStart(code);
  }

  function lineStart(code: Code): State | undefined {
    return effects.attempt(
      { tokenize: tokenizeClosingFence, partial: true },
      afterContent,
      initialSize
        ? factorySpace(effects, chunkStart, types.linePrefix, initialSize + 1)
        : chunkStart,
    )(code);
  }

  function chunkStart(code: Code): State | undefined {
    if (code === codes.eof) return afterContent(code);
    if (markdownLineEnding(code)) {
      return effects.check(nonLazyLine, chunkNonLazyStart, afterContent)(code);
    }
    return chunkNonLazyStart(code);
  }

  function contentContinue(code: Code): State | undefined {
    if (code === codes.eof) {
      const t = effects.exit(types.chunkDocument);
      self.parser.lazy[t.start.line] = false;
      return afterContent(code);
    }
    if (markdownLineEnding(code)) {
      return effects.check(nonLazyLine, nonLazyLineAfter, lineAfter)(code);
    }
    effects.consume(code);
    return contentContinue;
  }

  function chunkNonLazyStart(code: Code): State | undefined {
    const token = effects.enter(types.chunkDocument, {
      contentType: constants.contentTypeDocument,
      previous,
    });
    if (previous) previous.next = token;
    previous = token;
    return contentContinue(code);
  }

  function emptyContentNonLazyLineAfter(code: Code): State | undefined {
    effects.enter('containerBlockContent');
    return lineStart(code);
  }

  function nonLazyLineAfter(code: Code): State | undefined {
    effects.consume(code);
    const t = effects.exit(types.chunkDocument);
    self.parser.lazy[t.start.line] = false;
    return lineStart;
  }

  function lineAfter(code: Code): State | undefined {
    const t = effects.exit(types.chunkDocument);
    self.parser.lazy[t.start.line] = false;
    return afterContent(code);
  }

  function afterContent(code: Code): State | undefined {
    effects.exit('containerBlockContent');
    return after(code);
  }

  function after(code: Code): State | undefined {
    effects.exit('containerBlock');
    return ok(code);
  }

  function tokenizeClosingFence(
    this: TokenizeContext,
    effects: Parameters<Tokenizer>[0],
    ok: State,
    nok: State,
  ): State {
    let size = 0;
    return factorySpace(
      effects,
      closingPrefixAfter,
      types.linePrefix,
      self.parser.constructs.disable.null?.includes('codeIndented') ? undefined : constants.tabSize,
    );

    function closingPrefixAfter(code: Code): State | undefined {
      effects.enter('containerBlockFence');
      effects.enter('containerBlockSequence');
      return closingSequence(code);
    }

    function closingSequence(code: Code): State | undefined {
      if (code === codes.colon) {
        effects.consume(code);
        size++;
        return closingSequence;
      }
      if (size < sizeOpen) return nok(code);
      effects.exit('containerBlockSequence');
      return factorySpace(effects, closingSequenceEnd, types.whitespace)(code);
    }

    function closingSequenceEnd(code: Code): State | undefined {
      if (code === codes.eof || markdownLineEnding(code)) {
        effects.exit('containerBlockFence');
        return ok(code);
      }
      return nok(code);
    }
  }
}

function tokenizeNonLazyLine(
  this: TokenizeContext,
  effects: Parameters<Tokenizer>[0],
  ok: State,
  nok: State,
): State {
  const self = this;
  return start;

  function start(code: Code): State | undefined {
    effects.enter(types.lineEnding);
    effects.consume(code);
    effects.exit(types.lineEnding);
    return lineStart;
  }

  function lineStart(code: Code): State | undefined {
    return self.parser.lazy[self.now().line] ? nok(code) : ok(code);
  }
}

const syntax: Extension = { flow: { [codes.colon]: [containerBlock] } };

function current(context: CompileContext): ContainerBlock {
  return context.stack[context.stack.length - 1] as ContainerBlock;
}

const fromMarkdown: FromMarkdownExtension = {
  enter: {
    containerBlock(this: CompileContext, token: Token) {
      this.enter({ type: 'containerBlock', name: '', info: '', children: [] }, token);
    },
  },
  exit: {
    containerBlockName(this: CompileContext, token: Token) {
      current(this).name = this.sliceSerialize(token);
    },
    containerBlockInfo(this: CompileContext, token: Token) {
      current(this).info = this.sliceSerialize(token).trim();
    },
    containerBlock(this: CompileContext, token: Token) {
      const node = current(this);
      this.exit(token);
      toHtmlShape(node);
    },
  },
};

/** 画面に出す形（HTML の要素）を決める。変換と無害化は remark-rehype と rehype-sanitize が続けて行う */
function toHtmlShape(node: ContainerBlock): void {
  if (node.name === 'message') {
    node.data = {
      hName: 'aside',
      hProperties: {
        className: node.info === 'alert' ? ['message', 'message-alert'] : ['message'],
      },
    };
    return;
  }
  // タイトルは文字のまま出す（記法は解かない）。書いていなければ空にして印（details-untitled）を付け、画面が「詳細」と入れる。中身は div に入れて余白を付けられるようにする
  // 題は Markdown の木（text の節）に置かず、HTML の子（hChildren）として渡す。木に置くと、あとの
  // [[リンク]] の変換が題の中まで書き換え、ノートのリンクに数えてしまう
  const summary = {
    type: 'detailsSummary',
    data: node.info
      ? { hName: 'summary', hChildren: [{ type: 'text', value: node.info }] }
      : { hName: 'summary', hProperties: { className: ['details-untitled'] } },
    children: [],
  };
  const content = {
    type: 'detailsContent',
    data: { hName: 'div', hProperties: { className: ['details-content'] } },
    children: node.children,
  };
  node.data = { hName: 'details' };
  // remark-rehype は知らない種類の節も data.hName の要素にして中身を変換する
  node.children = [summary, content] as unknown as ContainerBlock['children'];
}

/** remark にメッセージとアコーディオンの読み方を足す */
export function remarkContainerBlock(this: Processor) {
  const data = this.data();
  data.micromarkExtensions ??= [];
  data.micromarkExtensions.push(syntax);
  data.fromMarkdownExtensions ??= [];
  data.fromMarkdownExtensions.push(fromMarkdown);
}
