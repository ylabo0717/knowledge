import { describe, expect, it } from 'vitest';
import { textBlocks } from './index.js';

/** 段落ごとの、すぐ上の見出し・原文・そのまま画面に出る所の文字 */
const read = (markdown: string) =>
  textBlocks(markdown).blocks.map(({ heading, range, plain }) => ({
    heading,
    source: markdown.slice(range.start, range.end),
    plain: plain.map(({ start, end }) => markdown.slice(start, end)),
  }));

/** 段落が 1 つの本文の、そのまま画面に出る所 */
const plainOf = (markdown: string) => read(markdown).flatMap(({ plain }) => plain);

describe('textBlocks（本文の段落と、そのまま画面に出る所）', () => {
  it('段落ごとに、すぐ上の見出しの文字と原文の範囲を返す。最初の見出しより前と、文字のない見出しの下は null', () => {
    expect(
      read(
        '前書き\n\n# **準備** [[手順]] #12\n\n本文\n\n## 詳細 `x`\n\n続き\n\n下線の見出し\n===\n\n終わり\n\n#\n\n後書き',
      ),
    ).toEqual([
      { heading: null, source: '前書き', plain: ['前書き'] },
      { heading: '準備 手順 #12', source: '本文', plain: ['本文'] },
      { heading: '詳細 x', source: '続き', plain: ['続き'] },
      { heading: '下線の見出し', source: '終わり', plain: ['終わり'] },
      { heading: null, source: '後書き', plain: ['後書き'] },
    ]);
  });

  it('引用・リスト・メッセージ・アコーディオンの中の段落も返す。引用の中の見出しは、節の見出しにしない', () => {
    expect(
      read(
        '# 節\n\n> ## 引用の見出し\n> 引用\n\n- 項目\n  - 入れ子\n- [ ] やること\n\n:::message\n補足\n:::\n\n:::details 題\n中身\n:::',
      ),
    ).toEqual(
      ['引用', '項目', '入れ子', 'やること', '補足', '中身'].map((text) => ({
        heading: '節',
        source: text,
        plain: [text],
      })),
    );
  });

  it('見出し・表・コード・数式・HTML・脚注の定義・リンクの定義は段落に入れない', () => {
    expect(
      read(
        '# 見出し\n\n| 表 |\n| --- |\n| 中 |\n\n```\nコード\n```\n\n$$\nx\n$$\n\n<div>\nHTML\n</div>\n\n<!--\nコメント\n-->\n\n[^1]: 脚注\n\n[名前]: https://example.com\n\n    字下げのコード',
      ),
    ).toEqual([]);
  });

  it('段落の中の装飾・リンク・コード・数式・画像・HTML・脚注の番号・番号・名前・URL は除き、隣り合う文字はつながない', () => {
    expect(
      plainOf(
        '一**太字**二*斜体*三~~消す~~四`コード`五$x$六[文字](/a)七[[題]]八![図](/b.png)九<b>十</b>か#12き@yamadaくhttps://example.com/aけ[^1]こ（www.example.com さa@example.com、し\n\n[^1]: 注',
      ),
    ).toEqual([
      ...'一二三四五六七八九十'.split(''),
      ...['か', 'き', 'く', 'け', 'こ（', ' さ', '、し'],
    ]);
  });

  it('リンクにならない角かっこの中の URL も除く', () => {
    expect(plainOf('前[メモ https://example.com/a 後')).toEqual(['前[メモ ', ' 後']);
  });

  it('#番号 や @名前 でない # と @ は、文字として残す', () => {
    expect(plainOf('C#4 と a@b と #番号')).toEqual(['C#4 と a@b と #番号']);
  });

  it('行ごとに分ける。引用の印・字下げ・行末の空白のある行も、文字のところは残す', () => {
    expect(plainOf('一行目  \n二行目 \n三行目')).toEqual(['一行目', '二行目', '三行目']);
    expect(plainOf('一行目\r\n二行目')).toEqual(['一行目', '二行目']);
    expect(plainOf('> 一行目\n> 二行目\n三行目')).toEqual(['一行目', '二行目', '三行目']);
    expect(plainOf('- 一行目\n  二行目')).toEqual(['一行目', '二行目']);
  });

  it('逃がした記号や文字参照のある行は、原文と画面の文字がそろわないので除く', () => {
    expect(plainOf('5 \\* 3\n次の行')).toEqual(['次の行']);
    expect(plainOf('A&amp;B\n次の行')).toEqual(['次の行']);
    expect(plainOf('A&#10;B')).toEqual([]);
    expect(plainOf('\\@yamada と \\#12')).toEqual([]);
  });

  it('BOM・絵文字があっても、位置は原文のもの', () => {
    expect(read('\uFEFF# 題\n\n🍣と𠮷野家')).toEqual([
      { heading: '題', source: '🍣と𠮷野家', plain: ['🍣と𠮷野家'] },
    ]);
  });

  it('空の本文には段落がない', () => {
    expect(read('')).toEqual([]);
  });
});
