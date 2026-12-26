import { markdown } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { renderNote } from '@knowledge/markdown';
import { describe, expect, it } from 'vitest';
import { noteSyntax } from './markdown-syntax';
import { parsed } from './testing/parsed-state';

/** 囲みの節と、公開した HTML の要素 */
const ELEMENTS: Record<string, string> = {
  StrongEmphasis: 'strong',
  Emphasis: 'em',
  Strikethrough: 'del',
};

/** 書く画面の構文木を、囲みと URL のリンクだけを要素にした HTML にする */
function read(doc: string): string {
  const state = parsed(
    EditorState.create({ doc, extensions: [markdown({ extensions: noteSyntax })] }),
  );
  let html = '';
  let at = 0;
  const skipTo = (to: number) => {
    html += doc.slice(at, to);
    at = to;
  };
  syntaxTree(state).iterate({
    enter(node) {
      const element = ELEMENTS[node.name];
      if (element !== undefined || node.name === 'URL') {
        skipTo(node.from);
        html += element === undefined ? '<a>' : `<${element}>`;
      } else if (node.name === 'EmphasisMark' || node.name === 'StrikethroughMark') {
        skipTo(node.from);
        at = node.to;
      }
    },
    leave(node) {
      const element = node.name === 'URL' ? 'a' : ELEMENTS[node.name];
      if (element === undefined) return;
      skipTo(node.to);
      html += `</${element}>`;
    },
  });
  skipTo(doc.length);
  return html;
}

/** 公開の変換の HTML。段落の要素と行き先を外す */
async function published(doc: string): Promise<string> {
  const { html } = await renderNote(doc);
  return html
    .replace(/<\/?p>/g, '')
    .replace(/<a [^>]*>/g, '<a>')
    .replaceAll('\n', '\n\n');
}

/** 囲みに見えて、文字のまま読む書き方 */
const PLAIN = [
  '営業時間は10:00~12:00、13:00~17:00です。',
  '100~200円、300~400円',
  '~消~すと ~「消」~す',
  'は~~~三つ~~~ と ~~二つと三つ~~~',
  '拡張子が*.logのものと*.tmpのもの',
  '正規表現は.*と.+と.*です',
  '引数は*(ポインタ)と*(参照)です',
  '価格は$*と%*です',
  '※*1、*2を参照（*3）と（*4）',
  '𠮷*.logと𠮷*.tmp',
];
/** 日本語の文の中でも囲みと読む書き方と、その HTML */
const MARKED = [
  ['**「重要」**です', '<strong>「重要」</strong>です'],
  ['これは*「斜体」*です', 'これは<em>「斜体」</em>です'],
  ['*注意。*次', '<em>注意。</em>次'],
  ['これは**(注)**と**.log**です', 'これは<strong>(注)</strong>と<strong>.log</strong>です'],
  ['価格は*税込*、*「税別」*です', '価格は<em>税込</em>、<em>「税別」</em>です'],
  ['これは *(注)* です', 'これは <em>(注)</em> です'],
  ['（*(注)*）と😀*(注)*😀', '（<em>(注)</em>）と😀<em>(注)</em>😀'],
  ['は*__太字__*を', 'は<em><strong>太字</strong></em>を'],
  ['は*~~古い~~*を', 'は<em><del>古い</del></em>を'],
  ['~~（消）~~すと10~20の~~古い~~', '<del>（消）</del>すと10~20の<del>古い</del>'],
] as const;

describe('書く画面の構文（公開の変換と同じに読む）', () => {
  it.each(PLAIN)('文字のまま読む: %s', async (doc) => {
    expect(read(doc)).toBe(doc);
    expect(await published(doc)).toBe(doc);
  });

  it.each(MARKED)('囲みと読む: %s', async (doc, html) => {
    expect(read(doc)).toBe(html);
    expect(await published(doc)).toBe(html);
  });

  it('太字・斜体・取り消し線を、日本語の約物が端にあっても読む', async () => {
    const doc = '**「重要」**です';
    expect(read(doc)).toBe('<strong>「重要」</strong>です');
    expect(read(doc)).toBe(await published(doc));
  });

  it('囲みの内と外の文字の種類がどの組み合わせでも、公開の変換と同じ所を囲みと読む', async () => {
    const outside = ['', 'は', 'a', '1', '!', '、', '😀', '葛\u{E0100}'];
    const inside = ['「', 'a', '(', '😀', '_'];
    // 始まりと終わりの判定は、それぞれの隣の文字で決まる。片方ずつと、両方が同じ隣のときを見る
    const lines = ['**', '*', '_', '~~', '~'].flatMap((mark) =>
      outside.flatMap((out) =>
        inside.flatMap((near) => [
          `${out}${mark}${near}x${mark}`,
          `${mark}x${near}${mark}${out}`,
          `${out}${mark}${near}x${near}${mark}${out}`,
        ]),
      ),
    );
    const doc = lines.join('\n\n');
    const [mine, theirs] = [read(doc), await published(doc)].map((html) => html.split('\n\n'));
    expect(mine).toEqual(theirs);
  });

  it('URL を、公開の変換と同じ所で終わらせる', async () => {
    const url = 'https://example.com/a';
    const lines = [
      `詳細は${url}。です`,
      `（${url}）と${url}を**太字**に`,
      `**${url}**を見る、${url}(参考)です、${url} です`,
      '（www.example.com/a）です',
      `[参考: ${url}。]を**太字**に`,
      `a${url}を`,
      `${url}/A_(B)を見る`,
    ];
    const doc = lines.join('\n\n');
    const [mine, theirs] = [read(doc), await published(doc)].map((html) => html.split('\n\n'));
    expect(mine).toEqual(theirs);
  });

  it('[[題]] の題の記号を、まわりの記法と組にしない', async () => {
    const lines = [
      '**[[a**b]]** と *[[c_d*]]*',
      '[[https://example.com/a の移行]]を**太字**に',
      '[[d* e と*c*',
      '[[f*]](g h) と*i*',
    ];
    const doc = lines.join('\n\n');
    const theirs = (await published(doc)).replace(/<a>/g, '[[').replace(/<\/a>/g, ']]');
    expect(read(doc).split('\n\n')).toEqual(theirs.split('\n\n'));
  });

  it('リンクの文字の中の URL は、リンクの終わりを越えて読まない', () => {
    const doc = '[https://example.com/a](/x)を見る';
    expect(read(doc)).toBe('[<a>https://example.com/a</a>](<a>/x</a>)を見る');
  });
});
