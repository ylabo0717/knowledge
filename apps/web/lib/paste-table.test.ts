// @vitest-environment jsdom
import { renderNote } from '@knowledge/markdown';
import { expect, it } from 'vitest';
import { convertTableOffer, pasteTransactions, tableOffer } from './paste-commands';
import { richMarkdown } from './rich-markdown';
import { pastedCells } from './table-grid';
import { apply, stateOf } from './testing/marked-state';
import { parseCellRange } from './text-paste';

async function published(text: string, rows: string) {
  const html = `<table><tr><th>項目</th><th>値</th></tr>${rows}</table>`;
  const pasted = { text: `項目\t値\n${text}`, html, plain: false };
  const state = pasteTransactions(stateOf('', tableOffer), pasted, (h, t) =>
    richMarkdown(h, t, 'https://example.org'),
  )?.at(-1)?.state;
  if (!state) throw new Error('表の案内がない');
  expect(state.doc.toString()).toBe(pasted.text);
  const md = apply(convertTableOffer('header'), state).doc.toString();
  const rendered = await renderNote(md, {
    resolveNumber: () => '0190c3a2-1111-7000-8000-00000000000a',
    resolveTitle: () => '0190c3a2-1111-7000-8000-00000000000a',
  });
  return new DOMParser().parseFromString(rendered.html, 'text/html');
}

it('表にした値を公開しても、記法をリンクや装飾に変えない', async () => {
  const values = [
    '__init__',
    '0012',
    '#12',
    'www.example.org',
    '@member',
    String.raw`https://example.org/a\|b`,
    'A|B',
    String.raw`C:\work\_in`,
    '&copy;',
    '~~OFF~~',
    '[[製造用語]]',
    '[名前](https://example.org)',
  ];
  const doc = await published(
    values.map((v) => `例\t${v}`).join('\n'),
    values.map((v) => `<tr><td>例</td><td>${v.replaceAll('&', '&amp;')}</td></tr>`).join(''),
  );
  expect([...doc.querySelectorAll('td:last-child')].map((cell) => cell.textContent)).toEqual(
    values,
  );
  expect(doc.querySelector('a,del,strong')).toBeNull();
});

it('指数、取消線、改行を公開後にも読み取れる', async () => {
  const doc = await published(
    '倍率\t102\n型番\tB-21\n実行\tstart\nstop',
    '<tr><td>倍率</td><td>10<sup>2</sup></td></tr><tr><td>型番</td><td><del>B-21</del></td></tr><tr><td>実行</td><td>start<br>stop</td></tr>',
  );
  expect(doc.body.textContent).toContain('10^2');
  expect(doc.querySelector('del')?.textContent).toBe('B-21');
  expect(doc.querySelector('td br')?.parentElement?.innerHTML).toMatch(/start<br>\s*stop/);
});

it('縦結合した担当は次の行にも残し、空欄は埋めない', async () => {
  const doc = await published(
    '製造\t開始\n点検\n\t搬送',
    '<tr><td rowspan="2">製造</td><td>開始</td></tr><tr><td>点検</td></tr><tr><td></td><td>搬送</td></tr>',
  );
  expect([...doc.querySelectorAll('td:first-child')].map((cell) => cell.textContent)).toEqual([
    '製造',
    '製造',
    '',
  ]);
});

it('改行がない表でも表示用の文字列で指数と取り消しを失わない', async () => {
  const doc = await published(
    '倍率\t102\n型番\tB-21',
    '<tr><td>倍率</td><td>10<sup>2</sup></td></tr><tr><td>型番</td><td><del>B-21</del></td></tr>',
  );
  expect(doc.body.textContent).toContain('10^2');
  expect(doc.querySelector('del')?.textContent).toBe('B-21');
});

it('取り消しの端の空白、複数桁の指数、下付き、横の結合を保つ', async () => {
  const doc = await published(
    'old new\ta b\n1012\tH2O\n横結合',
    '<tr><td><del>old </del>new</td><td>a<s> b</s></td></tr><tr><td>10<sup>12</sup></td><td>H<sub>2</sub>O</td></tr><tr><td colspan="2">横結合</td></tr>',
  );
  expect([...doc.querySelectorAll('td')].map((c) => c.textContent)).toEqual([
    'old new',
    'a b',
    '10^(12)',
    'H_(2)O',
    '横結合',
    '',
  ]);
  expect([...doc.querySelectorAll('del')].map((c) => c.textContent)).toEqual(['old', 'b']);
});
it.each([
  '<tr><td>違う</td><td>10<sup>2</sup></td></tr>',
  '<tr><td>例</td><td>10<sup>2</sup></td></tr></table><table>',
])('文字が違う表や複数の表は文字で届いた値にする %s', async (html) => {
  const doc = await published('例\t102', html);
  expect(doc.querySelector('td:last-child')?.textContent).toBe('102');
});

it('要素をまたぐ番号と URL は、表にしてもリンクにならない', async () => {
  const doc = await published(
    '例\t#12\n例\thttps://x.org\n倍率\t102',
    '<tr><td>例</td><td>#<b>12</b></td></tr><tr><td>例</td><td>https<i>://x.org</i></td></tr><tr><td>倍率</td><td>10<sup>2</sup></td></tr>',
  );
  expect(doc.querySelector('a')).toBeNull();
  expect([...doc.querySelectorAll('td:last-child')].map((c) => c.textContent)).toEqual([
    '#12',
    'https://x.org',
    '10^2',
  ]);
});

it('横の結合だけがある表は、右を空ける', async () => {
  const doc = await published('横結合', '<tr><td colspan="2">横結合</td></tr>');
  expect([...doc.querySelectorAll('td')].map((c) => c.textContent)).toEqual(['横結合', '']);
});

it('表の編集でも Web の表の改行を二行で表示する', () => {
  expect(
    pastedCells(
      '例\t実行\nA\tstart\nstop',
      '<table><tr><th>例</th><th>実行</th></tr><tr><td>A</td><td>start<br>stop</td></tr></table>',
    ),
  ).toEqual([
    ['例', '実行'],
    ['A', 'start\nstop'],
  ]);
});

it('Web の表の字下げは URL の値に含めない', async () => {
  const row =
    '<tr><td>例</td><td>\n  <a href="https://x.org">https://x.org</a>\n</td></tr><tr><td>倍率</td><td>10<sup>2</sup></td></tr>';
  const doc = await published('例\thttps://x.org\n倍率\t102', row);
  expect(doc.querySelector('td:last-child')?.textContent).toBe('https://x.org');
  expect(doc.querySelector('a')).toBeNull();
});

it.each([
  ['段落', '<p>山田</p><p>佐藤</p>', '山田\n\n佐藤', '山田<br>佐藤'],
  ['箇条書き', '<ul><li>掃除</li><li>施錠</li></ul>', '掃除\n施錠', '掃除<br>施錠'],
  ['div', '<div>掃除</div><div>施錠</div>', '掃除\n施錠', '掃除<br>施錠'],
  ['見出しと段落', '<h4>朝番</h4><p>山田</p>', '朝番\n\n山田', '朝番<br>山田'],
  ['複数行のコード', '<pre>npm ci\nnpm test\n</pre>', 'npm ci\nnpm test', 'npm ci<br>npm test'],
  ['桁をそろえたコード', '<pre>a   1\nbb  2</pre>', 'a   1\nbb  2', 'a   1<br>bb  2'],
  ['空けた段落', '<p>山田</p><p>&nbsp;</p><p>佐藤</p>', '山田\n\n佐藤', '山田<br><br>佐藤'],
  [
    '隣り合う取り消し線',
    '<s>山田</s><s>佐藤</s><p><s>鈴木</s></p>',
    '山田佐藤\n\n鈴木',
    '~~山田佐藤~~<br>~~鈴木~~',
  ],
])('セルの中の%sは、本文の表でも升目でも行を分ける', (_, cell, shown, markdown) => {
  const html = `<table><tr><td>担当</td><td>内容</td></tr><tr><td>${cell}</td><td>朝<br>夕</td></tr></table>`;
  const text = `担当\t内容\n${shown}\t朝\n夕`;
  const state = pasteTransactions(
    stateOf('', tableOffer),
    { text, html, plain: false },
    () => null,
  )?.at(-1)?.state;
  if (!state) throw new Error('表の案内がない');
  expect(apply(convertTableOffer('header'), state).doc.toString()).toBe(
    `| 担当 | 内容 |\n| --- | --- |\n| ${markdown} | 朝<br>夕 |\n\n`,
  );
  expect(pastedCells(text, html)).toEqual([
    ['担当', '内容'],
    [markdown.replaceAll('<br>', '\n'), '朝\n夕'],
  ]);
});

it('1 行だけの表のセルの中の改行を、行の区切りと間違えて表にしない', () => {
  const html =
    '<table><tr><td>a</td><td><div>一</div><div>二</div></td><td><b>c</b></td></tr></table>';
  const text = 'a\t一\n二\tc';
  const state = pasteTransactions(stateOf('', tableOffer), { text, html, plain: false }, (h, t) =>
    richMarkdown(h, t, 'https://example.org'),
  )?.at(-1)?.state;
  expect(state?.doc.toString()).toBe('a\n\n一\n\n二\n\n**c**');
  expect(state?.field(tableOffer)?.kind).toBe('richConverted');
  expect(pastedCells(text, html)).toEqual([['a', '一\n二', 'c']]);
});

it('段落を持つセルが 1 つだけなら、升目の値を置き換えず、いつもの貼り付けに任せる', () => {
  expect(pastedCells('一\n二', '<table><tr><td><p>一</p><p>二</p></td></tr></table>')).toBeNull();
});

it('結合したセルを 1 つだけ貼っても、右隣のセルを空にせず、いつもの貼り付けに任せる', () => {
  const html = (cell: string) => `<table><tr><td colspan="2">${cell}</td></tr></table>`;
  expect(pastedCells('合計', html('合計'))).toBeNull();
  expect(pastedCells('一\n二', html('<p>一</p><p>二</p>'))).toBeNull();
  expect(pastedCells('a\tb', html('<pre>a\tb</pre>'))).toBeNull();
  expect(pastedCells('a\t', '<table><tr><td><pre>a\t</pre></td></tr></table>')).toBeNull();
  const tall = '<table><tr><td rowspan="2">合計</td></tr><tr></tr></table>';
  expect(pastedCells('合計\r\n\r\n', tall)).toBeNull();
  // 表計算ソフトは、横に結合した範囲の空のセルもタブで運ぶ
  expect(pastedCells('合計\t\r\n', html('合計'))).toEqual([['合計', '']]);
});

it.each([
  ['行の分かれるセルのない', '夜', '夜'],
  ['行の分かれるセルのある', '夜\n朝', '夜</p><p>朝'],
])('%s Word の表で、HTML の折り返しと余分な空白を升目の値に混ぜない', (_, shown, cell) => {
  const html = `<table><tr><td><p>${cell}</p></td><td><p>終</p></td></tr><tr><td><p>担当者の\r\n名前</p></td><td><p>山田&nbsp;太郎</p></td></tr><tr><td><p><span>朝番の</span>\r\n<span>人</span></p></td><td><p>at \r\n  nine</p></td></tr></table>`;
  const text = `${shown}\t終\r\n担当者の名前\t山田 太郎\r\n朝番の人\tat nine`;
  expect(pastedCells(text, html)).toEqual([
    [shown, '終'],
    ['担当者の名前', '山田 太郎'],
    ['朝番の人', 'at nine'],
  ]);
  const quoted = '<table><tr><td><p>"朝</p></td><td><p>夕"</p></td></tr></table>';
  expect(pastedCells('"朝\t夕"', quoted)).toEqual([['"朝', '夕"']]);
  const spaced = '<table><tr><td><p>AB   12</p></td><td><p>d</p></td></tr></table>';
  expect(pastedCells('AB 12\td', spaced)).toEqual([['AB 12', 'd']]);
  // 値の中の続く空白は、一緒に届いた文字にもあるときは残す
  expect(pastedCells('AB   12\td', spaced)).toEqual([['AB   12', 'd']]);
  // セルを 1 行ずつ書いた文字を運ぶソフトもある
  const row = '<table><tr><td><p>一</p></td><td><p>二</p></td></tr></table>';
  expect(pastedCells('一\n二', row)).toEqual([['一', '二']]);
});

it('行数のとても多いコードがセルにあっても、例外を出さずに読む', () => {
  const code = Array.from({ length: 70_000 }, () => 'a').join('\n');
  const html = `<table><tr><td><pre>${code}</pre></td><td>b</td></tr></table>`;
  expect(pastedCells(`${code}\tb`, html)).toEqual([[code, 'b']]);
});

it('セルに文字で書いた <br> は改行ではないので、いつもどおり表にする', () => {
  const html =
    '<table><tr><td><p>名前</p></td><td>メモ</td></tr><tr><td>A</td><td>改行は &lt;br&gt; を使う @sato</td></tr></table>';
  expect(parseCellRange('名前\tメモ\nA\t改行は <br> を使う @sato', html)).toMatchObject({
    kind: 'cells',
  });
});
