import { describe, expect, it } from 'vitest';
import {
  linkDestination,
  parseCellRange,
  pastedUrl,
  plainPasteKey,
  tableMarkdown,
} from './text-paste';

/** Excel が範囲をコピーしたときに一緒に運ぶ HTML（中身は見ず、表があるかだけを見る） */
const SHEET_HTML = '<html><body><table border=0><tr><td>装置番号</td></tr></table></body></html>';

describe('parseCellRange', () => {
  it('タブで区切った行を、行ごとのセルにする。Excel の行末の改行（\\r\\n）は表に含めない', () => {
    const text = '装置番号\t処理件数\r\nA-01\t1,200\r\nA-02\t0012\r\n';
    expect(parseCellRange(text, SHEET_HTML)).toEqual({
      kind: 'cells',
      rows: [
        ['装置番号', '処理件数'],
        ['A-01', '1,200'],
        ['A-02', '0012'],
      ],
      end: text.length - 2,
    });
  });

  it('空のセルと、セルの中の | を値のまま保つ', () => {
    const text = '名前\t備考\t\nA|B\t\tx\n\t\t\n';
    expect(parseCellRange(text, SHEET_HTML)).toEqual({
      kind: 'cells',
      rows: [
        ['名前', '備考', ''],
        ['A|B', '', 'x'],
        ['', '', ''],
      ],
      end: text.length - 1,
    });
  });

  it('末尾に改行がなければ（Google スプレッドシート）、文字の終わりまでが表', () => {
    expect(parseCellRange('a\tb\nc\td', SHEET_HTML)).toEqual({
      kind: 'cells',
      rows: [
        ['a', 'b'],
        ['c', 'd'],
      ],
      end: 7,
    });
  });

  it('表の HTML を運んでいなければ、ログやコードとして表にしない（書式なし貼り付けも HTML を運ばない）', () => {
    const log = '2026-12-16 10:00:01\tINFO\tstarted\n2026-12-16 10:00:02\tWARN\tslow\n';
    expect(parseCellRange(log, '')).toEqual({ kind: 'text', reason: 'not-sheet' });
    expect(parseCellRange('\ta := 1\n\tb := 2\n', '<div><span>a</span></div>')).toEqual({
      kind: 'text',
      reason: 'not-sheet',
    });
  });

  it('行によって列の数が違えば、列がずれるので表にしない', () => {
    expect(parseCellRange('a\tb\nc\n', SHEET_HTML)).toEqual({ kind: 'text', reason: 'ragged' });
    expect(parseCellRange('a\tb\n\nc\td\n', SHEET_HTML)).toEqual({
      kind: 'text',
      reason: 'ragged',
    });
  });

  it('改行を含むセル（Excel は " で囲んで運ぶ）があれば、行の区切りと見分けられないので表にしない', () => {
    expect(parseCellRange('名前\tメモ\nA\t"1 行目\n2 行目"\n', SHEET_HTML)).toEqual({
      kind: 'text',
      reason: 'multiline-cell',
    });
    expect(parseCellRange('"a ""b""\nc"\td\ne\tf\n', SHEET_HTML)).toEqual({
      kind: 'text',
      reason: 'multiline-cell',
    });
  });

  it('" を含んでも改行のないセルは、値のまま保つ', () => {
    const text = '"引用"\t25" モニター\nx\ty\n';
    expect(parseCellRange(text, SHEET_HTML)).toEqual({
      kind: 'cells',
      rows: [
        ['"引用"', '25" モニター'],
        ['x', 'y'],
      ],
      end: text.length - 1,
    });
  });

  it('1 列だけ、1 行だけの範囲は表にしない', () => {
    expect(parseCellRange('a\nb\nc\n', SHEET_HTML)).toEqual({
      kind: 'text',
      reason: 'single-column',
    });
    expect(parseCellRange('A-01\t1,200\r\n', SHEET_HTML)).toEqual({
      kind: 'text',
      reason: 'single-row',
    });
  });
});

describe('tableMarkdown', () => {
  const rows = [
    ['装置番号', '処理件数'],
    ['A-01', '1,200'],
    ['', '0012'],
  ];

  it('1 行目を見出しにして GFM の表にする。値と空のセルはそのまま', () => {
    expect(tableMarkdown(rows, true)).toBe(
      '| 装置番号 | 処理件数 |\n| --- | --- |\n| A-01 | 1,200 |\n|  | 0012 |',
    );
  });

  it('見出しにしなければ、見出しの行を空にしてすべての行を本文にする', () => {
    expect(tableMarkdown(rows, false)).toBe(
      '|  |  |\n| --- | --- |\n| 装置番号 | 処理件数 |\n| A-01 | 1,200 |\n|  | 0012 |',
    );
  });

  it('セルの | は列の区切りにならないよう \\| に逃がす', () => {
    expect(
      tableMarkdown(
        [
          ['A|B', 'x'],
          ['||', ''],
        ],
        true,
      ),
    ).toBe('| A\\|B | x |\n| --- | --- |\n| \\|\\| |  |');
  });

  it('| の直前の \\ も文字のまま残す。\\ を重ねて逃がし、| を列の区切りにしない', () => {
    expect(
      tableMarkdown(
        [
          [String.raw`A\\|B`, String.raw`A\\\\|B`, String.raw`C:\\path`],
          ['x', 'y', 'z'],
        ],
        true,
      ),
    ).toBe(`${String.raw`| A\\\|B | A\\\\\|B | C:\\path |`}\n| --- | --- | --- |\n| x | y | z |`);
  });
});

describe('pastedUrl', () => {
  it('1 つの http(s) の URL だけなら、前後の空白と改行を除いて返す', () => {
    expect(pastedUrl('https://example.com/docs/manual?id=1#手順')).toBe(
      'https://example.com/docs/manual?id=1#手順',
    );
    expect(pastedUrl('  http://intra.example/a\n')).toBe('http://intra.example/a');
  });

  it('URL が複数、URL でない文字、http(s) 以外の URL なら null', () => {
    expect(pastedUrl('https://a.example https://b.example')).toBeNull();
    expect(pastedUrl('https://a.example\nhttps://b.example')).toBeNull();
    expect(pastedUrl('操作手順書')).toBeNull();
    expect(pastedUrl('詳しくは https://a.example')).toBeNull();
    expect(pastedUrl('ftp://files.example/a')).toBeNull();
    expect(pastedUrl('javascript:alert(1)')).toBeNull();
    expect(pastedUrl('https://')).toBeNull();
  });
});

describe('linkDestination', () => {
  it('対になった括弧はそのまま、対になっていない括弧はリンクを閉じないよう逃がす', () => {
    expect(linkDestination('https://ja.wikipedia.org/wiki/Go_(言語)')).toBe(
      'https://ja.wikipedia.org/wiki/Go_(言語)',
    );
    expect(linkDestination('https://example.com/a)b')).toBe('https://example.com/a\\)b');
    expect(linkDestination('https://example.com/(a')).toBe('https://example.com/\\(a');
    expect(linkDestination('https://example.com/)(')).toBe('https://example.com/\\)\\(');
  });
});

describe('plainPasteKey', () => {
  const key = (init: Partial<KeyboardEventInit> & { code: string; key: string }) => ({
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...init,
  });

  it('Ctrl+Shift+V、macOS の Cmd+Shift+V と Cmd+Option+Shift+V は書式なし貼り付け', () => {
    expect(plainPasteKey(key({ code: 'KeyV', key: 'V', ctrlKey: true, shiftKey: true }))).toBe(
      true,
    );
    expect(plainPasteKey(key({ code: 'KeyV', key: 'V', metaKey: true, shiftKey: true }))).toBe(
      true,
    );
    expect(
      plainPasteKey(key({ code: 'KeyV', key: '◊', metaKey: true, shiftKey: true, altKey: true })),
    ).toBe(true);
  });

  it('配列の違うキーボードでも、V の文字のキーなら書式なし貼り付け', () => {
    expect(plainPasteKey(key({ code: 'Period', key: 'V', ctrlKey: true, shiftKey: true }))).toBe(
      true,
    );
  });

  it('普通の貼り付け（Ctrl+V）やほかのキーは書式なし貼り付けでない', () => {
    expect(plainPasteKey(key({ code: 'KeyV', key: 'v', ctrlKey: true }))).toBe(false);
    expect(plainPasteKey(key({ code: 'KeyV', key: 'V', shiftKey: true }))).toBe(false);
    expect(plainPasteKey(key({ code: 'KeyC', key: 'C', ctrlKey: true, shiftKey: true }))).toBe(
      false,
    );
  });
});
