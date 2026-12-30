import { describe, expect, it } from 'vitest';
import type { NoteHeading } from './note.js';
import {
  EXCERPT_LENGTH,
  matchesSearch,
  type SearchEvidence,
  searchEvidence,
  semanticEvidence,
  termPattern,
} from './search.js';

/**
 * 題のない本文と、その見出し（packages/markdown が公開するときに取り出すのと同じく、最上位の見出しの原文で始まる位置を持つ）。
 * sources は見出しの行で、本文の頭から順に探す（同じ行が 2 つあれば 2 つ目は 1 つ目の後ろから探す）
 */
function note(
  body: string,
  sources: { line: string; depth: number; text: string; anchor: string }[] = [],
): { title: string; body: string; headings: NoteHeading[] } {
  let from = 0;
  const headings = sources.map(({ line, depth, text, anchor }) => {
    const offset = body.indexOf(line, from);
    if (offset < 0) throw new Error(`本文に見出しの行がない: ${line}`);
    from = offset + line.length;
    return { depth, text, anchor, offset };
  });
  return { title: '', body, headings };
}

/** 見出しの行が「## 見出し」で、アンカーが見出しの文字と同じ節 */
const h2 = (text: string) => ({ line: `## ${text}`, depth: 2, text, anchor: text });

/** 節に散っていない（1 つの抜粋の）本文の根拠。語が 1 つなら節に散ることはなく、添付ファイルを渡さなければ添付ファイルの根拠にはならない */
function single(evidence: SearchEvidence) {
  if (evidence.matchedIn === 'sections' || evidence.matchedIn === 'attachment') {
    throw new Error(`本文の 1 つの抜粋でない: ${evidence.matchedIn}`);
  }
  return evidence;
}

const excerptOf = (body: string, text: string) =>
  single(searchEvidence(note(body), [text])).excerpt;

const anchorOf = (n: ReturnType<typeof note>, text: string) =>
  single(searchEvidence(n, [text])).heading?.anchor ?? null;

describe('searchEvidence の抜粋', () => {
  it.each([
    [10_000, '遠い文 E104 の手順'],
    // 上限より長く記号が続けば、その先は読まず、切ったところに「…」を付ける
    [300_000, '…E104 の手順'],
  ])('一致の前に画面に出ない文字が %i 文字続く本文', (length, expected) => {
    const body = `遠い文![](/${'a'.repeat(length)}) E104 の手順`;
    expect(excerptOf(body, 'E104')).toBe(expected);
  });

  it.each([0, 1])('上限のところに絵文字があっても、文字の途中で切らない（ずれ %i）', (shift) => {
    // 記号のすぐ外に絵文字を並べ、読む範囲の端がその途中に来るようにする
    const emoji = '😀'.repeat(60);
    const hidden = (reach: number) => `![](/${'a'.repeat(reach - 20 + shift)})`;
    const body = `${emoji}${hidden(100_000)}E104${hidden(100_000)}${emoji}`;
    // 組の片方だけが残った文字は、JSON では \u で書かれる
    expect(JSON.stringify(excerptOf(body, 'E104'))).not.toMatch(/\\ud[89a-f]/i);
  });

  it.each([
    [`| ${'長い説明の文。'.repeat(300)} | 番号 | E104 | 手順 |`, '| '],
    [`**${'長い説明の文。'.repeat(300)}E104 の手順** のあと`, '**'],
  ])('節に散ったときも、長い行の記号を行の頭から見分けて外す', (line, mark) => {
    const evidence = searchEvidence(note(`${line}\n\n## 表\n\nE105 の表`, [h2('表')]), [
      'E104',
      'E105',
    ]);
    const [excerpt = ''] = evidence.matchedIn === 'sections' ? evidence.excerpts : [];
    expect(excerpt).toContain('E104');
    expect(excerpt).not.toContain(mark);
  });

  it('節に散ったときも、一致した行の中で上限より遠い文字は読まない', () => {
    const line = (word: string) => `遠い文![](/${'a'.repeat(300_000)}) ${word} の手順`;
    const long = note(`${line('E104')}\n\n## 表\n\nE105 の表`, [h2('表')]);
    expect(searchEvidence(long, ['E104', 'E105'])).toMatchObject({
      matchedIn: 'sections',
      excerpts: ['…E104 の手順', 'E105 の表'],
    });
  });

  it('一致の後ろで読むのを打ち切ったときも、「…」を付ける', () => {
    expect(excerptOf(`E104 の手順![](/${'a'.repeat(300_000)}) 遠い文`, 'E104')).toBe(
      'E104 の手順…',
    );
  });

  it.each(['', '\n', ' \n\n'])('読まなかったのが空白だけなら、「…」を付けない（%j）', (blank) => {
    const hidden = `![](/${'a'.repeat(60_000)})`;
    expect(excerptOf(`E104 の手順${hidden}${blank}`, 'E104')).toBe('E104 の手順');
    expect(excerptOf(`${blank}${hidden} E104 の手順`, 'E104')).toBe('E104 の手順');
  });

  it.each([
    ['>', 200_000],
    ['> ', 1_500],
  ])('長い行の途中に続く %s は、行の頭の記号ではないので残す', (mark, count) => {
    expect(excerptOf(`x${mark.repeat(count)} E104 の手順`, 'E104')).toMatch(/^…[> ]+E104 の手順$/);
  });

  it('短い本文は、空白と改行を 1 つの空白につめて全体を返す', () => {
    expect(excerptOf('# 手順\n\n本文の　途中に  検索の語\n', '検索')).toBe(
      '手順 本文の 途中に 検索の語',
    );
  });

  it('長い本文は、一致したところの 30 文字前から切り出し、切ったところに「…」を付ける', () => {
    const body = `${'あ'.repeat(200)}検索${'い'.repeat(200)}`;
    expect(excerptOf(body, '検索')).toBe(
      `…${'あ'.repeat(30)}検索${'い'.repeat(EXCERPT_LENGTH - 32)}…`,
    );
  });

  it('前後の空白と改行の並びは 1 文字と数えて切り出す', () => {
    const body = `${'あ\n\n'.repeat(100)}検索${'\n\nい'.repeat(100)}`;
    expect(excerptOf(body, '検索')).toBe(`…${'あ '.repeat(15)}検索${' い'.repeat(34)}…`);
  });

  it('一致したところが終わりに近ければ、本文の終わりまでの長さいっぱいを返す', () => {
    const body = `${'あ'.repeat(200)}検索い`;
    expect(excerptOf(body, '検索')).toBe(`…${'あ'.repeat(EXCERPT_LENGTH - 3)}検索い`);
  });

  it('本文に含まなければ（題だけに一致したら）、本文の先頭から返す', () => {
    const body = `\n\n${'う'.repeat(300)}`;
    expect(excerptOf(body, '検索')).toBe(`${'う'.repeat(EXCERPT_LENGTH)}…`);
  });

  it('英字の大文字と小文字を区別せずに探し、本文の書き方のまま返す', () => {
    const body = `${'x'.repeat(100)} Docker の使い方 ${'y'.repeat(100)}`;
    expect(excerptOf(body, 'docker')).toContain('Docker の使い方');
  });

  it('改行をまたいで一致しても、つめた空白でつないで返す', () => {
    expect(excerptOf('## 手順\r\n\r\nDocker の\r\n　コンテナを作り直す', 'の コンテナを')).toBe(
      '手順 Docker の コンテナを作り直す',
    );
  });

  it('絵文字などのサロゲートペアを途中で切らない', () => {
    // 対になっていないサロゲート（ペアの片方だけ）
    const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    // 終わりで切ると、100 文字目がペアの前半になる
    expect(excerptOf(`a${'😀'.repeat(100)}`, 'a')).not.toMatch(loneSurrogate);
    // 始めで切ると、切り出しの先頭がペアの後半になる
    expect(excerptOf(`${'😀'.repeat(100)}検索x`, '検索')).not.toMatch(loneSurrogate);
  });

  it('組み合わせた絵文字・国旗・半濁点を合成する日本語を、1 文字の途中で切らない', () => {
    // 家族の絵文字は 3 つの絵文字を ZWJ でつないだ 8 文字（UTF-16）。100 文字目は 13 個目の途中
    const family = '👨‍👩‍👧';
    expect(excerptOf(`a${family.repeat(20)}`, 'a')).toBe(`a${family.repeat(12)}…`);
    // 始めの 63 文字目は 8 個目の途中なので、その次から切り出す
    expect(excerptOf(`${family.repeat(20)}検索x`, '検索')).toBe(`…${family.repeat(12)}検索x`);
    // 国旗は 2 つの地域指示記号（4 文字）。並んだ国旗の途中から読んでも、対をずらさない
    const flag = '🇯🇵';
    expect(excerptOf(`a${flag.repeat(30)}`, 'a')).toBe(`a${flag.repeat(24)}…`);
    expect(excerptOf(`${flag.repeat(100)}E104${flag.repeat(100)}`, 'E104')).toBe(
      `…${flag.repeat(7)}E104${flag.repeat(16)}…`,
    );
    // 結合文字の半濁点（U+309A）を付けた「か」（鼻濁音）は、1 文字にまとめた文字がないので 2 文字。切ると半濁点のない「か」になる
    const nga = 'か\u309a';
    expect(excerptOf(`a${nga.repeat(60)}`, 'a')).toBe(`a${nga.repeat(49)}…`);
  });

  it('濁点を分けて書いた文字は、1 文字にまとめて数えて切り出す', () => {
    expect(excerptOf(`a${'が'.normalize('NFD').repeat(120)}`, 'a')).toBe(`a${'が'.repeat(99)}…`);
  });
});

describe('searchEvidence の一致したところ', () => {
  const manual = note(
    [
      '測定CSVの取込で止まったときの切り分け。',
      '',
      '# 原因',
      '',
      '装置IDの桁が変わると E104 になる。',
      '',
      '## 装置IDを4桁に戻す',
      '',
      '設定の画面で装置IDを4桁に戻してから取り込み直す。',
      '',
      '## 確認',
      '',
      'ログを見る。',
    ].join('\n'),
    [
      { line: '# 原因', depth: 1, text: '原因', anchor: '原因' },
      {
        line: '## 装置IDを4桁に戻す',
        depth: 2,
        text: '装置IDを4桁に戻す',
        anchor: '装置idを4桁に戻す',
      },
      h2('確認'),
    ],
  );

  it('一致したところを含む節の見出し（その前にある最後の見出し。深い見出しも数える）を返す', () => {
    expect(searchEvidence(manual, ['取り込み直す'])).toEqual({
      excerpt: expect.stringContaining('取り込み直す'),
      heading: {
        depth: 2,
        text: '装置IDを4桁に戻す',
        anchor: '装置idを4桁に戻す',
        offset: manual.body.indexOf('## 装置IDを4桁に戻す'),
      },
      matchedIn: 'body',
      coverage: 'section',
    });
    expect(anchorOf(manual, 'ログ')).toBe('確認');
  });

  it('本文で最初に一致したところの節を返し、抜粋もそこから作る', () => {
    // 「装置ID」は「原因」の節に先に現れる
    const evidence = single(searchEvidence(manual, ['装置ID']));
    expect(evidence.heading?.anchor).toBe('原因');
    expect(evidence.excerpt).toContain('装置IDの桁が変わると');
  });

  it('画面に出ない文字で先に一致しても、抜粋と節は画面に出る文字で一致したところから作る', () => {
    const recovery = note(
      [
        '## 過去資料',
        '[リンク](https://example.invalid/docs/E104)',
        '補足。'.repeat(44),
        '## 復旧手順',
        'E104 の場合は、元データを確認してください。',
      ].join('\n'),
      [h2('過去資料'), h2('復旧手順')],
    );
    const evidence = single(searchEvidence(recovery, ['E104']));
    expect(evidence).toMatchObject({ heading: { anchor: '復旧手順' }, matchedIn: 'body' });
    expect(evidence.excerpt).toContain('復旧手順 E104 の場合は、元データを確認してください。');
    expect(evidence.excerpt).not.toContain('example.invalid');
  });

  it('見出しの文字に一致したら、その見出しを返す', () => {
    expect(anchorOf(manual, '4桁に戻す')).toBe('装置idを4桁に戻す');
    expect(anchorOf(manual, '## 確認')).toBe('確認');
  });

  it('題だけに一致して本文に含まなければ、節はなく、題で一致したとする', () => {
    expect(searchEvidence(manual, ['切り分けの手順書'])).toEqual({
      excerpt: expect.stringMatching(/^測定CSVの取込で/),
      heading: null,
      matchedIn: 'title',
      coverage: 'title',
    });
  });

  it('最初の見出しより前（冒頭）で一致したら、節はないが本文で一致したとする', () => {
    expect(searchEvidence(manual, ['切り分け'])).toEqual({
      excerpt: expect.stringContaining('切り分け'),
      heading: null,
      matchedIn: 'body',
      coverage: 'section',
    });
  });

  it('見出しのない本文は、節はないが本文で一致したとする', () => {
    expect(searchEvidence(note('E104 は装置IDの桁の誤り'), ['E104'])).toEqual({
      excerpt: 'E104 は装置IDの桁の誤り',
      heading: null,
      matchedIn: 'body',
      coverage: 'section',
    });
  });

  it('同じ文字の見出しが並んでも、一致したところを含む方（連番の付いたアンカー）を返す', () => {
    const twice = note(
      ['## 確認', '', '取り込む前に見る。', '', '## 確認', '', 'E104 が消えたかを見る。'].join(
        '\n',
      ),
      [h2('確認'), { line: '## 確認', depth: 2, text: '確認', anchor: '確認-1' }],
    );
    expect(anchorOf(twice, 'E104')).toBe('確認-1');
    expect(anchorOf(twice, '取り込む')).toBe('確認');
  });

  it('英字の大文字と小文字を区別せず、空白と改行の並び（全角の空白も）は 1 つの空白とみなして探す', () => {
    const spaced = note(['## 手順', '', 'Docker の', '　コンテナを  作り直す'].join('\n'), [
      h2('手順'),
    ]);
    expect(anchorOf(spaced, 'docker')).toBe('手順');
    expect(anchorOf(spaced, 'の コンテナを 作り直す')).toBe('手順');
  });

  it('絵文字（サロゲートペア）を含む語も、絵文字のあとの節も、原文の位置で見出しと突き合わせる', () => {
    const emoji = note(
      [
        '🚀🚀🚀 リリースの前に',
        '',
        '## 🚀 リリース',
        '',
        '🎉  完了したら知らせる',
        '',
        '## 後片付け',
        '',
        '🧹 片付ける',
      ].join('\n'),
      [
        { line: '## 🚀 リリース', depth: 2, text: '🚀 リリース', anchor: '-リリース' },
        h2('後片付け'),
      ],
    );
    expect(anchorOf(emoji, '🎉 完了')).toBe('-リリース');
    expect(anchorOf(emoji, '🧹')).toBe('後片付け');
  });

  it('記号は正規表現としてではなく、書いたまま探す', () => {
    const symbols = note(['## 書き方', '', 'a.b(c)* と $1 を書く'].join('\n'), [h2('書き方')]);
    expect(anchorOf(symbols, 'a.b(c)*')).toBe('書き方');
    expect(searchEvidence(symbols, ['axb']).matchedIn).toBe('title');
  });

  it('リンクや画像の行き先（URL）、参照の定義、HTML のコメントだけに一致したら、節はなく、原文だけで一致したとする', () => {
    const hidden = note(
      [
        '## 参考',
        '',
        '[手順書](https://example.com/E104 "E105") と ![図](/files/E106.png)',
        '',
        '[手順]: https://example.com/E107',
        '',
        '<!-- E108 はまだ書かない -->',
      ].join('\n'),
      [h2('参考')],
    );
    for (const text of ['E104', 'E105', 'E106', 'E107', 'E108']) {
      const evidence = single(searchEvidence(hidden, [text]));
      expect(evidence).toMatchObject({ heading: null, matchedIn: 'source' });
      // 抜粋は原文で一致したところから作るので、一致した語が見える
      expect(evidence.excerpt).toContain(text);
    }
    // リンクの文字は画面に出る
    expect(anchorOf(hidden, '手順書')).toBe('参考');
  });

  it('コードの中に書いたリンクの記法・参照の定義・HTML のコメントは画面にそのまま出るので、その節で一致したとする', () => {
    const code = note(
      [
        '## 書き方',
        '',
        '`[手順書](https://example.com/E104)` と書くとリンクになり、``<!-- E105 -->`` と書くと画面に出ない。',
        '',
        '## 設定',
        '',
        '```md',
        '[手順]: https://example.com/E106',
        '![図](/files/E107.png)',
        '```',
        '',
        '## 例',
        '',
        '~~~~',
        '```',
        '<!-- E108 -->',
        '~~~~',
      ].join('\n'),
      [h2('書き方'), h2('設定'), h2('例')],
    );
    expect(searchEvidence(code, ['E104'])).toMatchObject({
      heading: { anchor: '書き方' },
      matchedIn: 'body',
    });
    expect(anchorOf(code, 'E105')).toBe('書き方');
    expect(anchorOf(code, 'E106')).toBe('設定');
    expect(anchorOf(code, 'E107')).toBe('設定');
    // ~~~~ の中の ``` はブロックを閉じない
    expect(anchorOf(code, 'E108')).toBe('例');
  });

  it('リストの項目の中に書いたコードのブロックも、そのブロックの中だけをコードとみなす', () => {
    const numbered = note(
      [
        '## 手順',
        '',
        '1. ```sh',
        '   ./run.sh',
        '   ```',
        '',
        '## 復旧手順',
        '',
        '詳しくは[過去資料](https://wiki.example/E104)を見る',
      ].join('\n'),
      [h2('手順'), h2('復旧手順')],
    );
    expect(searchEvidence(numbered, ['E104'])).toMatchObject({
      heading: null,
      matchedIn: 'source',
    });
    const bulleted = note(
      ['## 書き方', '', '- ```md', '  [手順](https://example.com/E104)', '  ```'].join('\n'),
      [h2('書き方')],
    );
    expect(searchEvidence(bulleted, ['E104'])).toMatchObject({
      heading: { anchor: '書き方' },
      matchedIn: 'body',
    });
    // リストの印のあとの ``` は開く印にだけなる。ブロックの中にあればただの中身で、ブロックを閉じない
    const inside = note(
      ['## 例', '', '```', '- ```', '[a](https://example.com/E104)', '```'].join('\n'),
      [h2('例')],
    );
    expect(searchEvidence(inside, ['E104'])).toMatchObject({
      heading: { anchor: '例' },
      matchedIn: 'body',
    });
    // 閉じる印は、開いた印と同じ深さの引用の中にだけある。引用の外で開いたブロックの中の「> ```」は中身
    const quoted = note(
      [
        '## 例',
        '',
        '```',
        '> ```',
        '[a](https://example.com/E104)',
        '```',
        '',
        '> ```',
        '> [b](https://example.com/E105)',
        '> ```',
      ].join('\n'),
      [h2('例')],
    );
    expect(searchEvidence(quoted, ['E104'])).toMatchObject({ matchedIn: 'body' });
    expect(searchEvidence(quoted, ['E105'])).toMatchObject({ matchedIn: 'body' });
  });

  it('コードの中で一致したら、コードを含む節を返す。コードの中の # の行は見出しではない', () => {
    const code = note(
      ['## 設定', '', '```sh', '# E104 のときの設定', 'export DEVICE_ID=0001', '```'].join('\n'),
      [h2('設定')],
    );
    expect(anchorOf(code, 'E104')).toBe('設定');
    expect(anchorOf(code, 'DEVICE_ID')).toBe('設定');
  });

  it('HTML のコメントの中に書いたコードやリンクは画面に出ない', () => {
    const commented = note(
      [
        '## 参考',
        '',
        '<!-- `E104` と [対処](https://example.com/x) は後で書く -->',
        '',
        '<!--',
        '```',
        'E105',
        '```',
        '-->',
      ].join('\n'),
      [h2('参考')],
    );
    expect(searchEvidence(commented, ['E104']).matchedIn).toBe('source');
    expect(searchEvidence(commented, ['対処']).matchedIn).toBe('source');
    expect(searchEvidence(commented, ['E105']).matchedIn).toBe('source');
  });

  it('閉じていないコードの印（`）と閉じていない HTML のコメントの始まりは、文中なら文字として出る', () => {
    const open = note(['## 記号', '', '` と <!-- を書く。E104 は出る'].join('\n'), [h2('記号')]);
    expect(anchorOf(open, 'E104')).toBe('記号');
  });

  it('行の頭で閉じていない HTML のコメントは、本文の終わりまで画面に出ない', () => {
    const open = note(['## 記号', '', '<!-- 書きかけ', '', 'E104 は出ない'].join('\n'), [
      h2('記号'),
    ]);
    expect(searchEvidence(open, ['E104']).matchedIn).toBe('source');
  });

  it('画面に出ない文字で先に一致しても、あとで画面に出る文字で一致したら、その節を返す', () => {
    const later = note(
      [
        '## 参考',
        '',
        '[対処](https://example.com/E104)',
        '',
        '## 対処',
        '',
        'E104 は装置IDを戻す',
      ].join('\n'),
      [h2('参考'), h2('対処')],
    );
    expect(anchorOf(later, 'E104')).toBe('対処');
  });

  it('画面に出ない範囲が重なっていても（HTML のコメントの中のリンク）、その中の一致は飛ばす', () => {
    const nested = note(
      [
        '## 参考',
        '',
        '<!-- [対処](https://example.com/x) E104 は後で書く -->',
        '',
        '## 対処',
        '',
        'E104 は装置IDを戻す',
      ].join('\n'),
      [h2('参考'), h2('対処')],
    );
    expect(anchorOf(nested, 'E104')).toBe('対処');
  });

  it('画面に出ない一致がいくつ並んでも、そのあとの画面に出る一致の節を返す', () => {
    // 1 文字の検索がリンクの行き先に 5,000 回一致する。手間が本文の長さに比例することは search.bench.ts で測る
    const links = '[a](/h/h/h/h/h)\n'.repeat(1_000);
    const crowded = note(['## a', '', links, '## b', '', 'h'].join('\n'), [h2('a'), h2('b')]);
    expect(anchorOf(crowded, 'h')).toBe('b');
  });

  it('閉じていないコメントの始まりや、長さの違うコードの印が多く並んでも、画面に出るかを正しく見分ける', () => {
    // 先頭から探し直すと本文の長さの 2 乗の手間がかかる並び。速さは search.bench.ts で測る
    const openers = note(['## a', '', 'x <!--'.repeat(20_000), '', '## b', '', 'E104'].join('\n'), [
      h2('a'),
      h2('b'),
    ]);
    expect(searchEvidence(openers, ['E104'])).toMatchObject({
      heading: { anchor: 'b' },
      matchedIn: 'body',
    });
    const ticks = Array.from({ length: 300 }, (_, i) => `${'`'.repeat(i + 1)}x`).join(' ');
    const unpaired = note(
      ['## a', '', `${ticks} [対処](https://example.com/E104)`, '', '## b', '', 'E104'].join('\n'),
      [h2('a'), h2('b')],
    );
    expect(anchorOf(unpaired, 'E104')).toBe('b');
  });
});

describe('searchEvidence の複数の語', () => {
  // 語が題と節に分かれている記事。「CSV」は題と冒頭にあり、「先頭ゼロ」は「E104 の原因と対処」の節にだけある
  const csv = {
    ...note(
      [
        '測定CSVを取り込めないときに、エラーの番号から原因を切り分ける。',
        '',
        '## E103 の原因と対処',
        '',
        '列の数が合わないときは、見出しの行を確かめる。',
        '',
        '## E104 の原因と対処',
        '',
        '先頭ゼロが落ちた場合、装置IDの「0012」が「12」に変わります。',
        '',
        '## CSVの書き出しの設定',
        '',
        '表計算ソフトで開いて保存すると、CSVの先頭ゼロが落ちる。',
      ].join('\n'),
      [h2('E103 の原因と対処'), h2('E104 の原因と対処'), h2('CSVの書き出しの設定')],
    ),
    title: '測定CSVの取込エラーを切り分ける',
  };

  it('すべての語が 1 つの節にそろえば、その節の見出しと、その節での最初の一致の抜粋を返す', () => {
    const evidence = searchEvidence({ ...csv, title: 'メモ' }, ['先頭ゼロ', 'CSV']);
    expect(evidence).toMatchObject({
      heading: { anchor: 'CSVの書き出しの設定' },
      matchedIn: 'body',
    });
    expect(evidence).toHaveProperty('excerpt', expect.stringContaining('CSVの先頭ゼロが落ちる'));
  });

  it('題にある語は本文になくてもよい。題にない語がそろう最初の節より、すべての語がそろう節を選ぶ', () => {
    expect(searchEvidence(csv, ['CSV', '先頭ゼロ'])).toMatchObject({
      heading: { anchor: 'CSVの書き出しの設定' },
      matchedIn: 'body',
    });
    // 「先頭ゼロ」と「装置ID」がそろうのは「E104 の原因と対処」だけ。「CSV」は題にある
    expect(searchEvidence(csv, ['CSV', '先頭ゼロ', '装置ID'])).toMatchObject({
      excerpt: expect.stringContaining('先頭ゼロが落ちた場合'),
      heading: { anchor: 'E104 の原因と対処' },
      matchedIn: 'body',
    });
  });

  it('語の順と、英字の大文字と小文字によらない', () => {
    expect(searchEvidence(csv, ['装置id', '先頭ゼロ', 'csv'])).toEqual(
      searchEvidence(csv, ['CSV', '先頭ゼロ', '装置ID']),
    );
  });

  it('題にない語が別々の節に散れば、1 つの節に決めず、語ごとの最初の一致した行を節ごとに本文の順で並べる', () => {
    const evidence = searchEvidence(csv, ['装置ID', '見出しの行']);
    expect(evidence).toEqual({
      matchedIn: 'sections',
      coverage: 'sections',
      excerpts: [
        '列の数が合わないときは、見出しの行を確かめる。',
        '先頭ゼロが落ちた場合、装置IDの「0012」が「12」に変わります。',
      ],
    });
    expect(evidence).not.toHaveProperty('heading');
  });

  it('節に散ったときの抜粋は、一致した行の中で一致したところの 30 文字前から切り出す', () => {
    const long = note(
      [
        '## 原因',
        '',
        `${'あ'.repeat(200)}先頭ゼロ${'い'.repeat(200)}`,
        '',
        '## 対処',
        '',
        '装置IDを戻す。',
      ].join('\n'),
      [h2('原因'), h2('対処')],
    );
    expect(searchEvidence(long, ['先頭ゼロ', '装置ID'])).toEqual({
      matchedIn: 'sections',
      coverage: 'sections',
      excerpts: [
        `…${'あ'.repeat(30)}先頭ゼロ${'い'.repeat(EXCERPT_LENGTH - 34)}…`,
        '装置IDを戻す。',
      ],
    });
  });

  it('冒頭（最初の見出しより前）も 1 つの節と数える', () => {
    expect(searchEvidence({ ...csv, title: '' }, ['取り込めない', 'エラーの番号'])).toEqual({
      excerpt: expect.stringContaining('測定CSVを取り込めない'),
      heading: null,
      matchedIn: 'body',
      coverage: 'section',
    });
    expect(searchEvidence({ ...csv, title: '' }, ['取り込めない', '0012'])).toEqual({
      matchedIn: 'sections',
      coverage: 'sections',
      excerpts: [
        '測定CSVを取り込めないときに、エラーの番号から原因を切り分ける。',
        '先頭ゼロが落ちた場合、装置IDの「0012」が「12」に変わります。',
      ],
    });
  });

  it('題にない語のどれかが画面に出ない文字にしかなければ、節を添えず、その語の一致で原文だけで一致したとする', () => {
    const linked = {
      ...note(['## 手順', '', '先頭ゼロを戻す。[資料](https://example.com/E104.pdf)'].join('\n'), [
        h2('手順'),
      ]),
      title: '測定CSV',
    };
    expect(searchEvidence(linked, ['先頭ゼロ', 'E104'])).toEqual({
      excerpt: expect.stringContaining('E104.pdf'),
      heading: null,
      matchedIn: 'source',
      coverage: 'source',
    });
    // 題にある語なら、画面に出ない一致は根拠にしない
    expect(searchEvidence({ ...linked, title: 'E104 の手順' }, ['先頭ゼロ', 'E104'])).toMatchObject(
      {
        heading: { anchor: '手順' },
        matchedIn: 'body',
      },
    );
  });

  it('どの語も本文になく題にだけあれば、題で一致したとする', () => {
    expect(searchEvidence(csv, ['取込エラー', '測定CSVの'])).toEqual({
      excerpt: expect.stringMatching(/^測定CSVを取り込めない/),
      heading: null,
      matchedIn: 'title',
      coverage: 'title',
    });
  });
});

describe('searchEvidence の語がそろったところ', () => {
  // すべての語がそろう場所の違う 3 件。「CSV 先頭ゼロ」をすべての語で探す
  const terms = ['CSV', '先頭ゼロ'];
  const importErrors = {
    ...note(
      [
        '## E104 の原因と対処',
        '',
        '先頭ゼロが落ちた場合、装置IDの「0012」が「12」に変わります。',
      ].join('\n'),
      [h2('E104 の原因と対処')],
    ),
    title: '測定CSVの取込エラーを切り分ける',
  };
  const ledger = {
    ...note(
      [
        '## 値が変わる例',
        '',
        '社員番号の先頭ゼロが消えて桁数が変わる。',
        '',
        '## 書き出しの設定',
        '',
        'CSVで書き出すときは文字列として保存する。',
      ].join('\n'),
      [h2('値が変わる例'), h2('書き出しの設定')],
    ),
    title: '帳票を開いたら社員番号の桁数が変わった',
  };
  const preparation = {
    ...note(
      ['## 装置データ', '', 'CSV形式の装置データは先頭ゼロを含む識別子で確認します。'].join('\n'),
      [h2('装置データ')],
    ),
    title: '取込テストの準備',
  };

  it('題にない語が 1 つの節にそろい、その節にない語が題にあれば、題と節でそろったとする', () => {
    expect(searchEvidence(importErrors, terms)).toMatchObject({
      matchedIn: 'body',
      coverage: 'titleAndSection',
      heading: { anchor: 'E104 の原因と対処' },
    });
  });

  it('題にない語が別々の節に散れば、複数の節でそろったとする', () => {
    expect(searchEvidence(ledger, terms)).toMatchObject({
      matchedIn: 'sections',
      coverage: 'sections',
    });
  });

  it('どの語も 1 つの節にあれば、題に語があってもなくても、同じ節でそろったとする', () => {
    expect(searchEvidence(preparation, terms)).toMatchObject({
      coverage: 'section',
      heading: { anchor: '装置データ' },
    });
    expect(searchEvidence({ ...preparation, title: 'CSVの取込' }, terms)).toMatchObject({
      coverage: 'section',
      heading: { anchor: '装置データ' },
    });
  });

  it('どの語も題にあれば、本文の節で抜粋を作っても、題でそろったとする', () => {
    expect(searchEvidence({ ...ledger, title: 'CSVの先頭ゼロ' }, terms)).toMatchObject({
      matchedIn: 'body',
      coverage: 'title',
      heading: { anchor: '値が変わる例' },
    });
    expect(searchEvidence({ ...preparation, title: 'CSVの先頭ゼロ' }, terms)).toMatchObject({
      matchedIn: 'body',
      coverage: 'title',
    });
    // 本文では画面に出ないところにだけあるときも
    const linked = {
      ...note('[資料](https://example.com/CSV/先頭ゼロ.pdf)'),
      title: 'CSVの先頭ゼロ',
    };
    expect(searchEvidence(linked, terms)).toMatchObject({ matchedIn: 'source', coverage: 'title' });
  });
});

describe('searchEvidence の添付ファイル', () => {
  // 添付ファイルにだけ語がある記事。題は「測定手順書」で、エラーの番号は添付ファイルの表にだけある
  const manual = {
    ...note(
      ['## 手順', '', '装置の電源を入れ、[測定表.pdf](/files/a/測定表.pdf) の順に測る。'].join(
        '\n',
      ),
      [h2('手順')],
    ),
    title: '測定手順書',
  };
  const table = {
    attachmentId: 'pdf-table',
    filename: '測定表.pdf',
    text: 'エラー一覧\n\nE-1234 温度が上限を超えた\nE-2001 電源の電圧が低い',
  };
  const appendix = {
    attachmentId: 'pdf-appendix',
    filename: '付録.pdf',
    text: '付録\n校正の手順と E-2001 の対処',
  };

  it('題にも本文にもない語が添付ファイルの文字にあれば、添付ファイルで一致したとし、そのファイルでの最初の一致から抜粋を作る', () => {
    expect(searchEvidence(manual, ['E-1234'], [table, appendix])).toEqual({
      matchedIn: 'attachment',
      coverage: 'attachment',
      attachments: [
        {
          attachmentId: 'pdf-table',
          filename: '測定表.pdf',
          excerpt: 'エラー一覧 E-1234 温度が上限を超えた E-2001 電源の電圧が低い',
        },
      ],
    });
  });

  it('どの語も題か本文にあれば、添付ファイルの文字にもあっても、いままでと同じ本文の根拠を返す', () => {
    expect(searchEvidence(manual, ['電源'], [table])).toMatchObject({
      matchedIn: 'body',
      heading: { anchor: '手順' },
    });
    expect(searchEvidence(manual, ['測定手順書'], [table])).toMatchObject({ matchedIn: 'title' });
  });

  it('題か本文にある語と添付ファイルにだけある語が混じれば、添付ファイルで一致したとし、添付ファイルにだけある語の一致から作る', () => {
    expect(searchEvidence(manual, ['測定手順書', '電源', '上限'], [table])).toEqual({
      matchedIn: 'attachment',
      coverage: 'attachment',
      attachments: [
        {
          attachmentId: 'pdf-table',
          filename: '測定表.pdf',
          excerpt: 'エラー一覧 E-1234 温度が上限を超えた E-2001 電源の電圧が低い',
        },
      ],
    });
  });

  it('同じ語に一致する全ファイルを、1 ファイルにつき 1 回ずつ本文の順で返す', () => {
    const files = ['a', 'b', 'c'].map((id) => ({
      attachmentId: id,
      filename: `${id}.csv`,
      text: `Count Count ${id}`,
    }));
    expect(searchEvidence(manual, ['count'], files)).toEqual({
      matchedIn: 'attachment',
      coverage: 'attachment',
      attachments: files.map(({ text, ...file }) => ({ ...file, excerpt: text })),
    });
  });

  it('ファイル名だけの一致も、公開中の版の再照合と結果に含める', () => {
    const filename = '検査データ[北].csv';
    const file = { ...table, filename: filename.normalize('NFD') };
    const published = { ...manual, tags: [], attachments: [file] };
    expect(matchesSearch(published, { target: 'withAttachments', terms: [filename] })).toBe(true);
    expect(matchesSearch(published, { target: 'any', terms: [filename] })).toBe(false);
    expect(searchEvidence(manual, [filename], [file])).toMatchObject({
      matchedIn: 'attachment',
      attachments: [{ attachmentId: file.attachmentId, filename: file.filename, excerpt: '' }],
    });
  });

  it('複数の語があれば、ファイルごとに最初の一致から抜粋を作り、本文の順に並べる', () => {
    const evidence = searchEvidence(manual, ['校正', 'E-2001', '温度'], [table, appendix]);
    expect(evidence).toEqual({
      matchedIn: 'attachment',
      coverage: 'attachment',
      attachments: [
        expect.objectContaining({ attachmentId: 'pdf-table' }),
        {
          attachmentId: 'pdf-appendix',
          filename: '付録.pdf',
          excerpt: '付録 校正の手順と E-2001 の対処',
        },
      ],
    });
  });

  it('探した語のない添付ファイルは並べない', () => {
    const evidence = searchEvidence(manual, ['校正'], [table, appendix]);
    expect(evidence).toMatchObject({ attachments: [{ attachmentId: 'pdf-appendix' }] });
  });

  it('添付ファイルの文字も、英字の大文字と小文字を区別せず、空白と改行の並びは 1 つの空白とみなして探す', () => {
    const pdf = {
      attachmentId: 'p',
      filename: 'p.pdf',
      text: `${'あ'.repeat(100)}Error\n\nCode 42`,
    };
    expect(searchEvidence(manual, ['error code'], [pdf])).toEqual({
      matchedIn: 'attachment',
      coverage: 'attachment',
      attachments: [
        {
          attachmentId: 'p',
          filename: 'p.pdf',
          excerpt: `…${'あ'.repeat(EXCERPT_LENGTH - 13)}Error Code 42`,
        },
      ],
    });
  });

  it('添付ファイルを渡さなければ、いままでと同じ根拠を返す', () => {
    expect(searchEvidence(manual, ['E-1234'])).toMatchObject({ matchedIn: 'title' });
  });
});

describe('識別子を識別子全体で照合する（おすすめの検索）', () => {
  const published = (title: string, body: string) => ({ title, body, tags: [], attachments: [] });
  const any = (terms: string[], wholeIdentifiers: boolean) => ({
    terms,
    target: 'any' as const,
    wholeIdentifiers,
  });

  it('matchesSearch は、語の識別子が続きの文字に接するところでは一致させない', () => {
    const near = published('ERR_420 の手順', 'ERR_42A と ERRX42 の対処');
    expect(matchesSearch(near, any(['ERR_42'], true))).toBe(false);
    expect(matchesSearch(published('手順', 'ERR_42 の対処'), any(['ERR_42'], true))).toBe(true);
    expect(matchesSearch(published('v1.20 の手順', ''), any(['v1.2'], true))).toBe(false);
    // 識別子を識別子全体で照合しなければ、いままでどおり部分一致
    expect(matchesSearch(near, any(['ERR_42'], false))).toBe(true);
  });

  it('searchEvidence は、識別子全体で一致したところから抜粋と節を作り、続きの文字に接する一致は使わない', () => {
    const n = note('ERR_420 の手順\n\n## 本題\n\nERR_42 の手順', [h2('本題')]);
    const whole = single(searchEvidence(n, ['ERR_42'], [], { wholeIdentifiers: true }));
    expect(whole).toMatchObject({ matchedIn: 'body', heading: { anchor: '本題' } });
    expect(whole.excerpt).toBe('ERR_420 の手順 本題 ERR_42 の手順');
    expect(single(searchEvidence(n, ['ERR_42'])).heading).toBeNull();
  });

  it('searchEvidence は、題の識別子も識別子全体で照合する', () => {
    const n = { ...note('ERR_42 の対処'), title: 'ERR_420 の一覧' };
    expect(searchEvidence(n, ['ERR_42'], [], { wholeIdentifiers: true })).toMatchObject({
      matchedIn: 'body',
      coverage: 'section',
    });
    expect(searchEvidence(n, ['ERR_42'])).toMatchObject({ coverage: 'title' });
  });
});

describe('semanticEvidence', () => {
  const n = note(
    '書き出し\n\n## 対処\n\n列を文字列として読む設定にする。\n\n## 確かめ方\n\n桁数を比べる',
    [h2('対処'), h2('確かめ方')],
  );
  const range = (text: string) => {
    const start = n.body.indexOf(text);
    return { start, end: start + text.length };
  };

  it('意味が近い節の本文の書き出しから抜粋を作り、節の見出しを添える（語の一致は作らない）', () => {
    expect(
      semanticEvidence(n, { anchor: '対処', ...range('列を文字列として読む設定にする。') }),
    ).toEqual({
      matchedIn: 'semantic',
      coverage: 'semantic',
      excerpt: '列を文字列として読む設定にする。',
      heading: { depth: 2, text: '対処', anchor: '対処', offset: n.body.indexOf('## 対処') },
    });
  });

  it('書き出しの節なら見出しを添えず、長い節の抜粋は節の範囲の中で切る', () => {
    expect(semanticEvidence(n, { anchor: null, ...range('書き出し') })).toMatchObject({
      excerpt: '書き出し',
      heading: null,
    });
    const long = note(`${'あ'.repeat(EXCERPT_LENGTH + 10)}\n\n## 次\n\n次の節`, [h2('次')]);
    const evidence = semanticEvidence(long, { anchor: null, start: 0, end: EXCERPT_LENGTH + 10 });
    expect(evidence.excerpt).toBe(`${'あ'.repeat(EXCERPT_LENGTH)}…`);
  });

  it('節が行の途中から始まっても、そこを行の頭と取り違えて文字を消さない', () => {
    const excerptFrom = (body: string, from: string) =>
      semanticEvidence(note(body), {
        anchor: null,
        start: body.indexOf(from),
        end: body.length,
      }).excerpt;
    expect(excerptFrom('> ```sh\n> 経費 > a\n> b\n> ```', '> a')).toBe('> a b');
    expect(excerptFrom('> ```sh\n> > a\n> ```', '> a')).toBe('> a');
    expect(excerptFrom('残りは 5 - 3 件\n- 次', '- 3')).toBe('- 3 件 次');
    // 字下げや引用の記号のすぐ後ろからなら、残りの記号も行の頭のもの
    expect(excerptFrom('- 親\n  - 子', '- 子')).toBe('子');
    expect(excerptFrom('> - 項目', '- 項目')).toBe('項目');
    // 改行が CR だけの本文でも、行の頭は同じ
    expect(excerptFrom('- 前\r残りは 5 - 3 件\r- 次', '- 3')).toBe('- 3 件 次');
  });

  it('いまの版の見出しにないアンカーなら見出しを添えない', () => {
    expect(
      semanticEvidence(n, { anchor: '消えた節', ...range('桁数を比べる') }).heading,
    ).toBeNull();
  });
});

describe('termPattern', () => {
  /** text の中で pattern に一致したところ（画面と同じく英字の大小を区別しない） */
  const found = (pattern: string, text: string) =>
    [...text.matchAll(new RegExp(pattern, 'giu'))].map((m) => [m.index, m[0]]);

  it('識別子全体で照合するなら、識別子の続きに接する一致を除く', () => {
    expect(found(termPattern('v1.2', true), 'v1.20 と v1.2。')).toEqual([[8, 'v1.2']]);
    expect(found(termPattern('ERR_42', true), 'ERR_420 / ERR_42A / err_42')).toEqual([
      [20, 'err_42'],
    ]);
    expect(found(termPattern('ERR_42', true), '手順ERR_42の確認')).toEqual([[2, 'ERR_42']]);
    expect(found(termPattern('ERR_42 手順', true), 'ERR_42  手順 と ERR_420 手順')).toEqual([
      [0, 'ERR_42  手順'],
    ]);
  });

  it('抜粋は識別子の途中で切らないので、識別子全体の印が切れた識別子の頭に付かない', () => {
    const tail = excerptOf(`v1.2 ${'a'.repeat(90)} v1.20 tail text`, 'v1.2');
    expect(found(termPattern('v1.2', true), tail)).toEqual([[0, 'v1.2']]);
    // 頭が識別子の途中なら識別子ごと外す（xv1.2 が …v1.2 と切れて、識別子全体の印に当たらない）
    const head = excerptOf(
      `${'あ'.repeat(60)}xv1.2 ${'c'.repeat(10)} ${'う'.repeat(15)}検索${'い'.repeat(200)}`,
      '検索',
    );
    expect(head.startsWith('… ccc')).toBe(true);
    expect(found(termPattern('v1.2', true), head)).toEqual([]);
    // 終わりが識別子の最後の英数字と結合文字の間に来ても、識別子ごと外す
    const accentEnd = excerptOf(
      `検索${'い'.repeat(93)}v1.20\u0301 tail ${'う'.repeat(100)}`,
      '検索',
    );
    expect(accentEnd.endsWith('い…')).toBe(true);
    expect(found(termPattern('v1.2', true), accentEnd)).toEqual([]);
    const keycapEnd = excerptOf(
      `検索${'い'.repeat(94)}ab1\ufe0f\u20e3 ${'う'.repeat(100)}`,
      '検索',
    );
    expect(keycapEnd.endsWith('い…')).toBe(true);
    // 終わりで切り落とすのが 30 文字を超える識別子（長い URL など）は、そのまま切る（頭では、一致したところまで 30 文字しかないので外しても一致は残る）
    const long = excerptOf(`検索${'い'.repeat(60)}${'x'.repeat(60)}`, '検索');
    expect(long.endsWith(`い${'x'.repeat(38)}…`)).toBe(true);
    // 一致を含む識別子は、切り落としが上限を超えるので外さない
    expect(excerptOf(`${'x'.repeat(60)}E104${'い'.repeat(200)}`, 'E104')).toMatch(/^…x+E104/);
    // 識別子の終わりに結合文字が続いても、書記素の途中で切らない
    const accent = excerptOf(
      `${'あ'.repeat(100)}abcdx\u0301${'あ'.repeat(26)}検索${'い'.repeat(200)}`,
      '検索',
    );
    expect(accent.startsWith('…あ')).toBe(true);
    const keycap = excerptOf(
      `${'あ'.repeat(100)}ab1\ufe0f\u20e3${'あ'.repeat(27)}検索${'い'.repeat(200)}`,
      '検索',
    );
    expect(keycap.startsWith('…あ')).toBe(true);
  });

  it('識別子全体で照合しないなら部分一致。語の中の空白はどの長さの空白にも一致し、記号はそのままの文字として探す', () => {
    expect(found(termPattern('v1.2', false), 'v1.20 と v1.2。')).toEqual([
      [0, 'v1.2'],
      [8, 'v1.2'],
    ]);
    expect(found(termPattern(' C++  50% ', false), 'c++ 50% と C++\n50%')).toEqual([
      [0, 'c++ 50%'],
      [10, 'C++\n50%'],
    ]);
  });
});

describe('抜粋の Markdown の記号', () => {
  it.each([
    [
      '見出しとリスト',
      '経費は 25 日締め。\n\n## 必要なもの\n\n- 領収書\n- [x] 申請書\n1. 出す',
      '経費は 25 日締め。 必要なもの 領収書 申請書 1. 出す',
    ],
    ['引用と入れ子', '経費\n> - **大事**な注意', '経費 大事な注意'],
    ['ノートのリンク', '経費は [[経費精算のやり方]] を見て', '経費は 経費精算のやり方 を見て'],
    [
      'リンクと画像',
      '経費は[社内の[規程]](https://example.invalid/a)と![図](/files/x.png)',
      '経費は社内の[規程]と図',
    ],
    [
      '強調と取り消し線',
      '経費 **太字** *斜体* ~~古い~~ 2 * 3 * 4 **閉じない',
      '経費 太字 斜体 古い 2 * 3 * 4 **閉じない',
    ],
    [
      'コードの中は書いたまま',
      '経費 `**a** [[b]]`\n```sh\n# 注釈 *.ts\n- x\n```\n終わり',
      '経費 **a** [[b]] # 注釈 *.ts - x 終わり',
    ],
    ['表', '経費\n\n| 項目 | 金額 |\n|---|--:|\n| 交通費 | 100 |', '経費 項目 金額 交通費 100'],
    ['メッセージ', '経費\n:::message alert\n注意\n:::', '経費 注意'],
    ['ファイル名の *', '経費の*.csvと*.tsvの*「写し」*', '経費の*.csvと*.tsvの「写し」'],
    ['正規表現の *', '経費は.*と.+と.*です', '経費は.*と.+と.*です'],
    ['絵文字の隣の *', '経費😀*.csvと*.tsvと1*😀「写し」*', '経費😀.csvと.tsvと1*😀「写し」*'],
    ['注の番号の *', '経費*1、*2を参照', '経費*1、*2を参照'],
    ['逃がした強調', '\\*経費\\* と **\\*太字\\***', '*経費* と *太字*'],
    ['引用の中のコード', '> ```sh\n> 経費 > a\n> > b\n> ```\n> 終わり', '経費 > a > b 終わり'],
    ['コメントと逃がし', '経費<!-- 内緒 --> snake\\_case', '経費 snake_case'],
  ])('%s は、読む画面と同じ文字にする', (_, body, expected) => {
    expect(excerptOf(body, '経費')).toBe(expected);
  });

  it('記号を外したあとの文字で、一致したところの前後の長さを決める', () => {
    const link = '[あ](https://example.invalid/とても長い行き先のページ)';
    expect(excerptOf(`${link.repeat(200)}検索${link.repeat(200)}`, '検索')).toBe(
      `…${'あ'.repeat(30)}検索${'あ'.repeat(EXCERPT_LENGTH - 32)}…`,
    );
  });

  it.each([
    ['手順は [[経費精算]] を見て', '[[経費', '手順は [[経費精算 を見て'],
    ['[[経費精算]] を見て', '[[経費', '[[経費精算 を見て'],
    ['あ [[経費精算]] を見て', '[[経費精算]]', 'あ [[経費精算]] を見て'],
    ['**検索語** です', '**検索語**', '**検索語** です'],
    ['あ **検索語** です', '**検索語**', 'あ **検索語** です'],
  ])('%s を記号ごと %s で探すと、一致したところの記号を残す', (body, term, expected) => {
    expect(excerptOf(body, term)).toBe(expected);
  });

  it('複数の語で探しても、それぞれの語が一致したところの記号を残す', () => {
    const evidence = searchEvidence(note('手順は **経費** と [[精算]] と *別*'), [
      '手順',
      '[[精算]]',
    ]);
    expect(single(evidence).excerpt).toBe('手順は 経費 と [[精算]] と 別');
  });

  it('長いコメントやコードの途中から切り出しても、本文全体で見分ける', () => {
    const secret = '内緒の話\n'.repeat(400);
    const link = '[a](https://example.invalid/xxxxxxxxxxxxxxxxxxxxxxxxxxxx) ';
    expect(excerptOf(`<!--\n${secret}-->\n${link.repeat(3)}検索語`, '検索語')).toBe('a a a 検索語');
    const fenced = `${'x\n'.repeat(300)}\`\`\`ts\nconst 検索語 = 1;\n\`\`\`\n${'y\n'.repeat(300)}`;
    expect(excerptOf(`\`\`\`\`md\n${fenced}\`\`\`\``, '検索語')).toContain(
      'x ```ts const 検索語 = 1; ``` y',
    );
  });

  it('意味が近い節の書き出しも、コメントの途中から始まれば中身を出さない', () => {
    const body = '<!--\n内緒の話\n-->\n**本文**です';
    const chunk = { anchor: null, start: body.indexOf('内緒'), end: body.length };
    expect(semanticEvidence({ body, headings: [] }, chunk).excerpt).toBe('本文です');
  });

  it('画面に出ないところでの一致は、原文のまま見せる', () => {
    expect(excerptOf('[規程](https://example.invalid/kitei)', 'kitei')).toBe(
      '[規程](https://example.invalid/kitei)',
    );
  });
});
