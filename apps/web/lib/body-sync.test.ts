import { markdown } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import {
  diagramKey,
  imageKey,
  offsetOf,
  pairBlocks,
  positionAt,
  sourceBlocks,
  sourceHeadings,
  syncMarks,
} from './body-sync';
import { noteSyntax } from './markdown-syntax';
import { parsed } from './testing/parsed-state';

const headingsOf = (doc: string) =>
  sourceHeadings(
    parsed(EditorState.create({ doc, extensions: [markdown({ extensions: noteSyntax })] })),
  ).map(({ level, text, line }) => ({ level, text, line }));

describe('原稿の見出し（sourceHeadings）', () => {
  it('最上位の見出しを原稿の順に、段と文字と行で返す。同じ文字の見出しもそれぞれ返す', () => {
    const doc = [
      '# 手順書',
      '',
      '## 第1章',
      '### 設定',
      '本文',
      '## 第2章',
      '### 設定 ###',
      '',
      '下線の見出し',
      '---',
    ].join('\n');
    expect(headingsOf(doc)).toEqual([
      { level: 1, text: '手順書', line: 1 },
      { level: 2, text: '第1章', line: 3 },
      { level: 3, text: '設定', line: 4 },
      { level: 2, text: '第2章', line: 6 },
      { level: 3, text: '設定', line: 7 },
      { level: 2, text: '下線の見出し', line: 9 },
    ]);
  });

  it('引用・リスト・コードブロックの中の見出しは数えない（公開の変換が節にしないものと同じ）', () => {
    const doc = ['> # 引用', '- # リスト', '```', '# コード', '```', '# 本物'].join('\n');
    expect(headingsOf(doc)).toEqual([{ level: 1, text: '本物', line: 6 }]);
  });

  it(':::message・:::details の中の見出しは数えない（公開の変換が囲みの中に入れ、節にしないものと同じ）', () => {
    const doc = [
      ':::message',
      '## 補足の見出し',
      ':::',
      '## 一つ目',
      '::::details 開く',
      '# 詳細の見出し',
      ':::message alert',
      '### 入れ子の見出し',
      ':::',
      '## 詳細の続き',
      '::::',
      '## 二つ目',
      ':::note',
      '## 知らない名前は囲みにしない',
      ':::',
    ].join('\n');
    expect(headingsOf(doc)).toEqual([
      { level: 2, text: '一つ目', line: 4 },
      { level: 2, text: '二つ目', line: 12 },
      { level: 2, text: '知らない名前は囲みにしない', line: 14 },
    ]);
  });

  it('囲みの中のコードブロックの ::: でも囲みは閉じる（公開の変換と同じ）', () => {
    const doc = [':::message', '```', ':::', '## 囲みの外', '```', '## コードの外'].join('\n');
    expect(headingsOf(doc)).toEqual([{ level: 2, text: '囲みの外', line: 4 }]);
  });

  it('段落のすぐ下の :::message も段落を区切って囲みを開く（公開の変換と同じ）', () => {
    expect(headingsOf('本文\n:::message\n## 中\n:::\n## 外')).toEqual([
      { level: 2, text: '外', line: 5 },
    ]);
  });

  it('空白 4 つで字下げした ::: は囲みを閉じない（公開の変換と同じ）', () => {
    expect(headingsOf(':::message\n    :::\n## a\n:::')).toEqual([]);
  });

  it('外側より短い ::: は外側の囲みを閉じない（公開の変換と同じ）', () => {
    expect(headingsOf('::::details\nFoo\n:::\n---\n::::\n# b')).toEqual([
      { level: 1, text: 'b', line: 6 },
    ]);
  });

  it('::: だけの行は、開いている囲みがなくても閉じの印として読み、段落を切る（公開の変換と違う既知の差）', () => {
    // 公開の変換は囲みの外の ::: を段落の文字にする。エディターで同じにするには、その行で囲みが閉じたかを覚える必要があり、
    // 途中から読み直すと古い読み方が残るので覚えない。すぐ下の下線は見出しにならない（公開の変換では「Foo」が下線の見出し）
    expect(headingsOf('Foo\n:::\n---')).toEqual([]);
    // 引用・リストの中の ::: は遅延の続きも断つので、次の行とその下の下線が最上位の見出しになる（公開の変換では区切り線）
    expect(headingsOf('> :::\nFoo\n---\n\n# A')).toEqual([
      { level: 2, text: 'Foo', line: 2 },
      { level: 1, text: 'A', line: 5 },
    ]);
    expect(headingsOf('1. x\n:::\nFoo\n---')).toEqual([{ level: 2, text: 'Foo', line: 3 }]);
  });

  it('編集して途中から読み直しても、最初から読んだときと同じ見出しを返す（::: の行の読み方が前の読み取りに残らない）', () => {
    const pad = 'これは長い段落です。'.repeat(20);
    const cases = [
      // 囲みの中を編集すると、閉じの行まで前の読み取りを使い回すことがある
      { doc: ':::message\n本文\n\n## 中\n:::\n## 外', from: '本文', to: '本x文' },
      { doc: ':::message\n本文\n\n> 引用\n:::\n## 外', from: '本文', to: '本x文' },
      { doc: ':::message\n本文\n\n## 中\n:::\n\n## 外', from: '本文', to: '本x文' },
      {
        doc: `:::message\n:::\n:::\n---\n\n${pad}\n\n# 外`,
        from: ':::\n:::\n---',
        to: 'xyz\n:::\n---',
      },
      { doc: `:::message\nxyz\n:::\n---\n\n${pad}\n\n# 外`, from: 'xyz', to: ':::' },
    ];
    for (const { doc, from, to } of cases) {
      const before = parsed(
        EditorState.create({ doc, extensions: [markdown({ extensions: noteSyntax })] }),
      );
      const at = doc.indexOf(from);
      const edited = parsed(
        before.update({ changes: { from: at, to: at + from.length, insert: to } }).state,
      );
      const fresh = parsed(
        EditorState.create({
          doc: edited.doc.toString(),
          extensions: [markdown({ extensions: noteSyntax })],
        }),
      );
      const shape = (state: EditorState) =>
        sourceHeadings(state).map(({ level, text, line }) => ({ level, text, line }));
      expect(shape(edited)).toEqual(shape(fresh));
    }
  });

  it('どの位置で 1 文字足しても消しても、途中から読み直した構文木は最初から読んだものと同じ', () => {
    const docs = [
      ':::message\n本文\n\n## 中\n:::\n## 外',
      '::::details 開く\n# 詳\n:::message alert\n### 入\n:::\n## 続\n::::\n## 後',
      ':::message\n```\n:::\n## 外\n```\n## 後',
      'Foo\n:::\n---\n:::note\n## a\n:::\n> q\n:::message\n> r\n:::\n## b',
      // 内側の閉じの行が外側も閉じる
      ':::message\n本文\n\n:::details t\n:::\n## 外',
      ':::message\n> 引用\n:::message\n::::\n## 外',
      ':::message\n    code\n```\n::::\n## 外',
      `:::message\n:::\n:::\n---\n\n${'これは長い段落です。'.repeat(20)}\n\n# 外`,
    ];
    const read = (doc: string) =>
      parsed(EditorState.create({ doc, extensions: [markdown({ extensions: noteSyntax })] }));
    const mismatches: string[] = [];
    for (const doc of docs) {
      const before = read(doc);
      for (let at = 0; at <= doc.length; at++) {
        const edits = [
          { from: at, insert: 'x' },
          ...(at < doc.length ? [{ from: at, to: at + 1 }] : []),
        ];
        for (const change of edits) {
          const edited = parsed(before.update({ changes: change }).state);
          const text = edited.doc.toString();
          if (syntaxTree(edited).toString() !== syntaxTree(read(text)).toString()) {
            mismatches.push(JSON.stringify(text));
          }
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('文字のない見出しも位置の対応のために返す（文字は空）', () => {
    expect(headingsOf('#\n\n# 次')).toEqual([
      { level: 1, text: '', line: 1 },
      { level: 1, text: '次', line: 3 },
    ]);
  });

  it('見出しのない原稿は空', () => {
    expect(headingsOf('段落だけ\n\n- リスト')).toEqual([]);
  });
});

const marksOf = (doc: string) => {
  const state = parsed(
    EditorState.create({ doc, extensions: [markdown({ extensions: noteSyntax })] }),
  );
  return syncMarks(
    sourceBlocks(state, (at, edge) => ({ line: state.doc.lineAt(at).number, edge })),
  );
};

/** 原稿の高くなるものの見分ける値 */
const keysOf = (doc: string) => {
  const state = parsed(
    EditorState.create({ doc, extensions: [markdown({ extensions: noteSyntax })] }),
  );
  return sourceBlocks(state, () => 0).flatMap((block) =>
    block.kind === 'tall' ? [block.key] : [],
  );
};

describe('目印の数え方（syncMarks）', () => {
  it('見出しは上端、高くなるものは上端・下端・次の要素の上端、そのほかは数えない', () => {
    expect(
      syncMarks([
        { kind: 'other', top: 0 },
        { kind: 'heading', top: 10 },
        { kind: 'tall', key: 'a', top: 20, bottom: 400 },
        { kind: 'other', top: 420 },
        { kind: 'other', top: 500 },
      ]),
    ).toEqual([10, 20, 400, 420]);
  });

  it('次の要素が見出しや高くなるものなら、その上端を続けて数える', () => {
    expect(
      syncMarks([
        { kind: 'tall', key: 'a', top: 0, bottom: 100 },
        { kind: 'tall', key: 'b', top: 120, bottom: 300 },
        { kind: 'heading', top: 320 },
      ]),
    ).toEqual([0, 100, 120, 120, 300, 320, 320]);
  });

  it('最後の高くなるものは上端と下端だけ', () => {
    expect(syncMarks([{ kind: 'tall', key: 'a', top: 0, bottom: 100 }])).toEqual([0, 100]);
  });
});

describe('両側の見出しと高くなるものを対にする（pairBlocks）', () => {
  it('片側にしかない高くなるものはそのほかにし、両側の目印の数をそろえる', () => {
    const [a, b] = pairBlocks(
      [
        { kind: 'tall', key: 'x', top: 0, bottom: 10 },
        { kind: 'heading', top: 20 },
        { kind: 'tall', key: 'only-a', top: 30, bottom: 40 },
      ],
      [
        { kind: 'tall', key: 'x', top: 0, bottom: 100 },
        { kind: 'tall', key: 'only-b', top: 110, bottom: 200 },
        { kind: 'heading', top: 210 },
      ],
    );
    expect(syncMarks(a)).toEqual([0, 10, 20, 20]);
    expect(syncMarks(b)).toEqual([0, 100, 110, 210]);
  });

  it('同じ値の画像が片側に多くても、本文の順を保って対にする（前にある片側だけの画像は残さない）', () => {
    // 原稿は参照の形を数えず、プレビューは参照の画像も同じ URL で数える
    const [a, b] = pairBlocks(
      [
        { kind: 'heading', top: 0 },
        { kind: 'tall', key: 'a', top: 10, bottom: 20 },
      ],
      [
        { kind: 'tall', key: 'a', top: 0, bottom: 100 },
        { kind: 'heading', top: 110 },
        { kind: 'tall', key: 'a', top: 120, bottom: 220 },
      ],
    );
    expect(syncMarks(a)).toEqual([0, 10, 20]);
    expect(syncMarks(b)).toEqual([110, 120, 220]);
  });

  it('片側だけに見出しがあると、それは対にしない（どれも同じ値なので、前から順に対にする）', () => {
    const [a, b] = pairBlocks(
      [
        { kind: 'heading', top: 0 },
        { kind: 'heading', top: 10 },
        { kind: 'tall', key: 'a', top: 20, bottom: 30 },
        { kind: 'heading', top: 40 },
      ],
      [
        { kind: 'heading', top: 0 },
        { kind: 'tall', key: 'a', top: 100, bottom: 200 },
        { kind: 'heading', top: 300 },
      ],
    );
    expect(a.map((block) => block.kind)).toEqual(['heading', 'other', 'tall', 'heading']);
    expect(syncMarks(a)).toEqual([0, 20, 30, 40, 40]);
    expect(syncMarks(b)).toEqual([0, 100, 200, 300, 300]);
  });

  it('両側の初めと終わりの同じ並びはそのまま対にし、何千の見出しでも全部対にする', () => {
    const headings = Array.from({ length: 5000 }, (_, top) => ({ kind: 'heading' as const, top }));
    const [a, b] = pairBlocks(headings, headings);
    expect(syncMarks(a)).toHaveLength(5000);
    expect(syncMarks(b)).toHaveLength(5000);
  });

  it('食い違う中ほどが大きすぎるときは、手間を抑えるため中ほどの見出しだけを前から順に対にする', () => {
    const side = (name: string) => [
      ...Array.from({ length: 450 }, (_, i) => ({
        kind: 'tall' as const,
        key: `${name}${i}`,
        top: i,
        bottom: i,
      })),
      { kind: 'tall' as const, key: 'common', top: 500, bottom: 500 },
      { kind: 'heading' as const, top: 600 },
      ...Array.from({ length: 450 }, (_, i) => ({
        kind: 'tall' as const,
        key: `${name}-${i}`,
        top: i,
        bottom: i,
      })),
    ];
    const [a, b] = pairBlocks(side('x'), side('y'));
    expect(syncMarks(a)).toEqual([600]);
    expect(syncMarks(b)).toEqual([600]);
  });

  it('両端に片側だけの画像があって中ほどが大きすぎても、間の見出しは全部対にする', () => {
    const headings = Array.from({ length: 500 }, (_, top) => ({ kind: 'heading' as const, top }));
    const [a, b] = pairBlocks(headings, [
      { kind: 'tall', key: 'logo', top: -2, bottom: -1 },
      ...headings,
      { kind: 'tall', key: 'logo', top: 600, bottom: 601 },
    ]);
    expect(syncMarks(a)).toHaveLength(500);
    expect(syncMarks(b)).toEqual(headings.map(({ top }) => top));
  });

  it('片側だけにある画像は対にせず、後ろの見出しを取り違えない', () => {
    const [a, b] = pairBlocks(
      [
        { kind: 'tall', key: 'a', top: 0, bottom: 10 },
        { kind: 'heading', top: 20 },
        { kind: 'tall', key: 'b', top: 30, bottom: 40 },
        { kind: 'heading', top: 50 },
        { kind: 'tall', key: 'a', top: 60, bottom: 70 },
      ],
      [
        { kind: 'heading', top: 200 },
        { kind: 'tall', key: 'b', top: 300, bottom: 400 },
        { kind: 'heading', top: 500 },
        { kind: 'tall', key: 'a', top: 600, bottom: 700 },
      ],
    );
    expect(syncMarks(a)).toEqual([20, 30, 40, 50, 50, 60, 70]);
    expect(syncMarks(b)).toEqual([200, 300, 400, 500, 500, 600, 700]);
  });
});

describe('原稿の目印（sourceBlocks を syncMarks で数えたもの）', () => {
  it('見出しは行の上端、段落の初めの画像は行の上端と下端と次の要素の上端を、原稿の順に返す', () => {
    const doc = [
      '# 手順',
      '',
      '![画面](/files/a)',
      '*キャプション*',
      '',
      '| 表 |',
      '| -- |',
      '',
      '![続けて文](/files/b) のあとの文',
      '',
      '## 次',
    ].join('\n');
    expect(marksOf(doc)).toEqual([
      { line: 1, edge: 'top' },
      { line: 3, edge: 'top' },
      { line: 3, edge: 'bottom' },
      { line: 6, edge: 'top' },
      { line: 9, edge: 'top' },
      { line: 9, edge: 'bottom' },
      { line: 11, edge: 'top' },
      { line: 11, edge: 'top' },
    ]);
  });

  it('最上位の Mermaid の図は、始まりの ``` の行の上端と終わりの ``` の行の下端と次の要素の上端を返す（ほかの言語のコードは返さない）', () => {
    const doc = [
      '```mermaid',
      'graph TD',
      '  A --> B',
      '```',
      '',
      '```ts',
      'const a = 1;',
      '```',
      '',
      '> ```mermaid',
      '> graph TD',
      '> ```',
    ].join('\n');
    expect(marksOf(doc)).toEqual([
      { line: 1, edge: 'top' },
      { line: 4, edge: 'bottom' },
      { line: 6, edge: 'top' },
    ]);
  });

  it('言語のあとにファイル名を付けた図（```mermaid:flow.mmd）も目印にする（公開の変換が : の前を言語にするのと同じ）', () => {
    const doc = ['```mermaid:flow.mmd', 'graph TD', '```', '', '## 次'].join('\n');
    expect(marksOf(doc)).toEqual([
      { line: 1, edge: 'top' },
      { line: 3, edge: 'bottom' },
      { line: 5, edge: 'top' },
      { line: 5, edge: 'top' },
    ]);
  });

  it('行内の HTML（公開の変換が文字のまま出す）の後ろの画像は、段落の初めの画像とみなさない', () => {
    expect(marksOf('<a name="f"></a> ![図](/files/a)')).toEqual([]);
  });

  it('参照の形の画像と、エディターだけが画像の印と読む ![注意]・URL に空白のある画像は目印にしない', () => {
    const doc = [
      '![図][ref]',
      '',
      '![注意] 本文',
      '',
      '![](画面 1.png)',
      '',
      '[ref]: /files/a',
    ].join('\n');
    expect(marksOf(doc)).toEqual([]);
  });

  it('URL の逃がし（\\ と文字参照）を戻し、図の字下げは見ずに見分ける値にする（プレビューは逃がしを戻した src と字下げを除いた記述）', () => {
    const doc = [
      '![](a\\_b&amp;c&#x41;.png)',
      '',
      ' ```mermaid',
      ' graph TD',
      '   A --> B',
      ' ```',
    ].join('\n');
    expect(keysOf(doc)).toEqual([imageKey('a_b&cA.png'), diagramKey('graph TD\n  A --> B')]);
  });

  it('URL の逃がしは 1 回の置き換えで戻す（\\& のあとの文字参照は戻さない）。文字にしない番号は置き換えの文字にする', () => {
    expect(keysOf(['![](a\\&amp;b.png)', '', '![](c&#xD800;d&#0;.png)'].join('\n'))).toEqual([
      imageKey('a&amp;b.png'),
      imageKey('c\uFFFDd\uFFFD.png'),
    ]);
  });

  it('画像は URL、図は記述を見分ける値にする（プレビューの src は逃がした形でも同じ値になる）', () => {
    const doc = [
      '![](/files/画面.png)',
      '',
      '![](</a b.png>)',
      '',
      '```mermaid',
      'graph TD',
      '```',
    ].join('\n');
    expect(keysOf(doc)).toEqual([
      imageKey('/files/%E7%94%BB%E9%9D%A2.png'),
      imageKey('/a%20b.png'),
      diagramKey('graph TD\n'),
    ]);
  });

  it('URL が空の画像（![]()）も目印にする（公開の変換は src の空の画像にする）', () => {
    expect(marksOf('![]()')).toEqual([
      { line: 1, edge: 'top' },
      { line: 1, edge: 'bottom' },
    ]);
  });

  it('文の途中の画像と、引用・リストの中の画像は目印にしない（プレビューで本文の直下の段落の初めにならない）', () => {
    const doc = [
      '文の途中の ![画像](/files/a)',
      '',
      '> ![引用](/files/b)',
      '- ![リスト](/files/c)',
    ].join('\n');
    expect(marksOf(doc)).toEqual([]);
  });
});

describe('本文とプレビューの位置の対応（positionAt と offsetOf）', () => {
  // 本文: 見出しが 100・300 にあり、全体で 500。プレビュー: 同じ見出しが 50・450 にあり、全体で 1000
  const source = { breaks: [100, 300], end: 500 };
  const preview = { breaks: [50, 450], end: 1000 };
  const map = (offset: number) =>
    offsetOf(preview.breaks, preview.end, positionAt(source.breaks, source.end, offset));

  it('見出しの位置どうしを対応させる', () => {
    expect(map(100)).toBe(50);
    expect(map(300)).toBe(450);
  });

  it('節の中は、節の長さの割合で対応させる', () => {
    expect(map(200)).toBe(250);
    expect(map(400)).toBe(725);
  });

  it('最初の見出しより前と、全体の端も対応させる', () => {
    expect(map(0)).toBe(0);
    expect(map(50)).toBe(25);
    expect(map(500)).toBe(1000);
  });

  it('全体より外の位置は端にそろえる', () => {
    expect(map(-20)).toBe(0);
    expect(map(900)).toBe(1000);
  });

  it('見出しのない原稿は、全体の割合で対応させる', () => {
    const position = positionAt([], 400, 100);
    expect(position).toEqual({ section: -1, fraction: 0.25 });
    expect(offsetOf([], 2000, position)).toBe(500);
  });

  it('同じ文字の見出しが繰り返しても、出現の順で選んだ節に対応させる', () => {
    // 3 つ目の見出し（2 つ目の「設定」）の節の中ほど
    const position = positionAt([0, 100, 200, 300], 400, 250);
    expect(position).toEqual({ section: 2, fraction: 0.5 });
    expect(offsetOf([0, 1000, 2000, 3000], 4000, position)).toBe(2500);
  });

  it('プレビューがまだ古く見出しが足りなければ、足りない節はプレビューの末尾にする', () => {
    expect(offsetOf([50], 1000, { section: 3, fraction: 0.5 })).toBe(1000);
  });

  it('長さのない節（見出しが続く）は節の初めにする', () => {
    expect(positionAt([100, 100], 300, 100)).toEqual({ section: 1, fraction: 0 });
    expect(offsetOf([100, 100], 300, { section: 0, fraction: 0.5 })).toBe(100);
  });
});
