import { describe, expect, it } from 'vitest';
import {
  attachmentIdsIn,
  attachmentKind,
  attachmentPath,
  CONTENT_TEXT_MAX,
  contentIsTruncated,
  detectAttachmentType,
  detectImageType,
  hasWritten,
  isReadableContentType,
  newAttachmentWriters,
  normalizeContentText,
} from './attachment.js';

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));

const bytes = (...values: (number | string)[]) =>
  new Uint8Array(
    values.flatMap((v) => (typeof v === 'string' ? [...v].map((c) => c.charCodeAt(0)) : [v])),
  );

describe('detectImageType', () => {
  it.each([
    ['PNG', bytes(0x89, 'PNG', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 'IHDR'), 'image/png'],
    ['JPEG', bytes(0xff, 0xd8, 0xff, 0xe0, 0, 16, 'JFIF'), 'image/jpeg'],
    ['GIF87a', bytes('GIF87a', 1, 0, 1, 0), 'image/gif'],
    ['GIF89a', bytes('GIF89a', 1, 0, 1, 0), 'image/gif'],
    ['WebP', bytes('RIFF', 0x24, 0, 0, 0, 'WEBPVP8 '), 'image/webp'],
  ])('%s は中身の先頭のバイト列で見分ける', (_, data, type) => {
    expect(detectImageType(data)).toBe(type);
  });

  it.each([
    ['SVG', bytes('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
    ['XML の宣言付きの SVG', bytes('<?xml version="1.0"?><svg></svg>')],
    ['PDF', bytes('%PDF-1.7')],
    ['テキスト', bytes('PNG ではない文字')],
    ['RIFF でも WebP でないもの（WAVE）', bytes('RIFF', 0x24, 0, 0, 0, 'WAVEfmt ')],
    ['途中で切れた PNG', bytes(0x89, 'PNG')],
    ['空', bytes()],
  ])('%s は受け付ける画像ではない', (_, data) => {
    expect(detectImageType(data)).toBeNull();
  });
});

/** 図のエディターが書き出す SVG。root の要素の編集用のデータを content に持つ */
const diagramSvg = (root: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="9px" content="&lt;${root} host=&quot;localhost&quot;&gt;&lt;/${root}&gt;"><g/></svg>`;

/** 名前 names の部品を持つ ZIP（中身は空。中央ディレクトリと終わりの記録だけを正しく書く） */
function zip(names: string[], comment = '') {
  const u16 = (n: number) => [n & 0xff, n >> 8];
  const u32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24];
  const local = [...ascii('PK'), 3, 4, ...Array(26).fill(0)];
  const central = names.flatMap((name) => [
    ...u32(0x02014b50),
    ...Array(24).fill(0),
    ...u16(name.length),
    ...u16(0),
    ...u16(0),
    ...Array(12).fill(0),
    ...ascii(name),
  ]);
  const eocd = [
    ...u32(0x06054b50),
    0,
    0,
    0,
    0,
    ...u16(names.length),
    ...u16(names.length),
    ...u32(central.length),
    ...u32(local.length),
    ...u16(comment.length),
    ...ascii(comment),
  ];
  return Uint8Array.from([...local, ...central, ...eocd]);
}

/**
 * ストリーム names を持つ複合ファイル（512 バイトのセクター）。セクター 0 が FAT、1 から先がディレクトリ（1 セクターに 4 項目）。
 * viaDifat なら FAT の場所をヘッダーではなく DIFAT のセクター（最後のセクター）に書く
 */
function cfb(names: string[], { viaDifat = false } = {}) {
  const FREE = 0xffffffff;
  const END = 0xfffffffe;
  const entries = ['Root Entry', ...names];
  const dirSectors = Math.ceil(entries.length / 4);
  const total = 1 + dirSectors + (viaDifat ? 1 : 0);
  const out = new Uint8Array(512 * (total + 1));
  const view = new DataView(out.buffer);
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  view.setUint16(0x1e, 9, true);
  view.setUint32(0x2c, 1, true);
  view.setUint32(0x30, 1, true);
  for (let i = 0; i < 109; i++) view.setUint32(0x4c + i * 4, FREE, true);
  const sector = (n: number) => (n + 1) * 512;
  if (viaDifat) {
    const difat = total - 1;
    view.setUint32(0x44, difat, true);
    for (let i = 0; i < 128; i++) view.setUint32(sector(difat) + i * 4, FREE, true);
    view.setUint32(sector(difat), 0, true);
    view.setUint32(sector(difat) + 127 * 4, END, true);
  } else {
    view.setUint32(0x44, END, true);
    view.setUint32(0x4c, 0, true);
  }
  for (let i = 0; i < 128; i++) view.setUint32(sector(0) + i * 4, FREE, true);
  view.setUint32(sector(0), 0xfffffffd, true);
  for (let d = 0; d < dirSectors; d++) {
    view.setUint32(sector(0) + (1 + d) * 4, d === dirSectors - 1 ? END : 2 + d, true);
  }
  entries.forEach((name, i) => {
    const at = sector(1 + Math.floor(i / 4)) + (i % 4) * 128;
    for (const [j, c] of [...name].entries()) view.setUint16(at + j * 2, c.charCodeAt(0), true);
    view.setUint16(at + 0x40, (name.length + 1) * 2, true);
    out[at + 0x42] = i === 0 ? 5 : 2;
  });
  return out;
}

describe('detectAttachmentType', () => {
  it.each([
    ['PNG', bytes(0x89, 'PNG', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 'IHDR'), 'image/png'],
    ['PDF', bytes('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n'), 'application/pdf'],
    [
      'Word（docx）',
      zip(['[Content_Types].xml', '_rels/.rels', 'word/document.xml']),
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ],
    [
      'Excel（xlsx、末尾にコメント付き）',
      zip(['[Content_Types].xml', 'xl/workbook.xml'], 'コメント'),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ],
    [
      'PowerPoint（pptx）',
      zip(['[Content_Types].xml', 'ppt/presentation.xml']),
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    ],
    ['Word（doc）', cfb(['WordDocument', '1Table']), 'application/msword'],
    ['Excel（xls）', cfb(['Workbook']), 'application/vnd.ms-excel'],
    ['Excel 5.0（xls）', cfb(['Book']), 'application/vnd.ms-excel'],
    ['PowerPoint（ppt）', cfb(['PowerPoint Document']), 'application/vnd.ms-powerpoint'],
    [
      'ディレクトリが 2 セクター目に続く xls',
      cfb(['SummaryInformation', 'DocumentSummaryInformation', 'CompObj', 'Workbook']),
      'application/vnd.ms-excel',
    ],
    [
      'FAT の場所を DIFAT に書き、ディレクトリが 2 セクター目に続く doc',
      cfb(['SummaryInformation', 'DocumentSummaryInformation', 'CompObj', 'WordDocument'], {
        viaDifat: true,
      }),
      'application/msword',
    ],
    ['UTF-8 のテキスト', bytes('名前,数\r\nりんご,3\n\tタブ'), 'text/plain'],
    ['Shift_JIS の CSV', bytes(0x82, 0xa0, ',', 0x82, 0xa2, '\r\n'), 'text/plain'],
    ['ISO-2022-JP のテキスト', bytes(0x1b, '$B$"', 0x1b, '(B'), 'text/plain'],
    [
      'SVG（画像ではなくテキスト）',
      bytes('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      'text/plain',
    ],
    ['図（編集用のデータの入った SVG）', bytes(diagramSvg('mxfile')), 'image/svg+xml'],
    ['圧縮しない編集用のデータの図', bytes(diagramSvg('mxGraphModel')), 'image/svg+xml'],
    [
      'BOM・XML の宣言・コメント・doctype で始まる図',
      bytes(
        0xef,
        0xbb,
        0xbf,
        '<?xml version="1.0" encoding="UTF-8"?>\n<!-- 図 -->\n',
        '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n',
        diagramSvg('mxfile'),
      ),
      'image/svg+xml',
    ],
    [
      '編集用のデータでない content を持つ SVG',
      bytes('<svg content="&lt;svg&gt;"></svg>'),
      'text/plain',
    ],
    [
      '編集用のデータを中の要素に持つ SVG',
      bytes('<svg><g content="&lt;mxfile&gt;"/></svg>'),
      'text/plain',
    ],
    ['図の例を途中に書いたテキスト', bytes(`例: ${diagramSvg('mxfile')}`), 'text/plain'],
    ['HTML', bytes('<!DOCTYPE html>\n<html lang="ja"></html>'), 'text/html'],
    ['doctype のない HTML', bytes('\r\n<HTML><body></body></HTML>'), 'text/html'],
    [
      'BOM とコメントで始まる HTML',
      bytes(0xef, 0xbb, 0xbf, '<!-- made by AI --> <!-- a -->\n<!doctype html><p>'),
      'text/html',
    ],
    ['HTML の断片', bytes('<div>part</div>'), 'text/plain'],
    ['HTML の例を途中に書いたテキスト', bytes('e.g. <!doctype html><html>'), 'text/plain'],
    ['コメントが並ぶだけのテキスト', bytes('<!-- a -->'.repeat(400)), 'text/plain'],
    ['空', bytes(), 'text/plain'],
    [
      'BOM 付きの UTF-16LE の CSV',
      bytes(0xff, 0xfe, 'a', 0, ',', 0, 0x42, 0x30, '\r', 0, '\n', 0),
      'text/plain',
    ],
    [
      'BOM 付きの UTF-16BE のテキスト',
      bytes(0xfe, 0xff, 0x30, 0x42, 0, '\t', 0, 'x'),
      'text/plain',
    ],
    [
      'パスワードを掛けた xlsx',
      cfb(['EncryptionInfo', 'EncryptedPackage']),
      'application/octet-stream',
    ],
  ])('%s は中身で見分ける', (_, data, type) => {
    expect(detectAttachmentType(data)).toBe(type);
  });

  it.each([
    ['Office の部品のない ZIP（JAR）', zip(['META-INF/MANIFEST.MF', 'a.class'])],
    ['[Content_Types].xml のない ZIP', zip(['word/document.xml'])],
    ['終わりの記録のない ZIP', zip(['[Content_Types].xml', 'word/document.xml']).slice(0, -22)],
    ['Office のストリームのない複合ファイル（MSI）', cfb(['䡀㼿䕷', 'SummaryInformation'])],
    ['途中で切れた複合ファイル', cfb(['WordDocument']).slice(0, 600)],
    ['実行ファイル', bytes('MZ', 0x90, 0, 3, 0, 0, 0)],
    ['NUL を含むテキスト', bytes('abc', 0, 'def')],
    ['制御文字を含む UTF-16LE', bytes(0xff, 0xfe, 'a', 0, 1, 0)],
    ['長さが奇数の UTF-16LE', bytes(0xff, 0xfe, 'a', 0, 'b')],
  ])('%s は受け付けない', (_, data) => {
    expect(detectAttachmentType(data)).toBeNull();
  });
});

it('DIFAT の鎖が自分を指していても、同じ番号を積み続けずに終わる', () => {
  const data = cfb(['WordDocument'], { viaDifat: true });
  const view = new DataView(data.buffer);
  // DIFAT のセクター（最後のセクター）の次の DIFAT を、自分自身にする
  const difat = data.length / 512 - 2;
  view.setUint32((difat + 1) * 512 + 127 * 4, difat, true);
  expect(detectAttachmentType(data)).toBe('application/msword');
});

it('DIFAT に並ぶセクターも、ヘッダーに書いた FAT のセクター数を超えた分は FAT として使わない', () => {
  // ディレクトリが 2 セクター目に続き、2 セクター目に WordDocument がある。FAT の場所は DIFAT にだけ書いてある
  const data = cfb(
    ['SummaryInformation', 'DocumentSummaryInformation', 'CompObj', 'WordDocument'],
    {
      viaDifat: true,
    },
  );
  // FAT のセクター数を 0 にすると、DIFAT の FAT を使わないので、ディレクトリの 2 セクター目へ進めない
  new DataView(data.buffer).setUint32(0x2c, 0, true);
  expect(detectAttachmentType(data)).toBeNull();
});

describe('attachmentKind', () => {
  it('画像とそれ以外に分ける', () => {
    expect(attachmentKind('image/webp')).toBe('image');
    expect(attachmentKind('application/pdf')).toBe('file');
    expect(attachmentKind('text/plain')).toBe('file');
  });
});

describe('attachmentPath', () => {
  const id = '019a0000-0000-7000-8000-000000000001';

  it('/files/{ID}/{ファイル名} にし、ファイル名は URL に使えない文字を符号にする', () => {
    expect(attachmentPath({ id, filename: 'スクリーンショット 1.png' })).toBe(
      `/files/${id}/${encodeURIComponent('スクリーンショット')}%201.png`,
    );
  });

  it('Markdown のリンクを閉じてしまう括弧とスラッシュも符号にする', () => {
    expect(attachmentPath({ id, filename: 'a)(b/c.png' })).toBe(`/files/${id}/a%29%28b%2Fc.png`);
  });
});

describe('attachmentIdsIn', () => {
  const a = '019a0000-0000-7000-8000-00000000000a';
  const b = '019a0000-0000-7000-8000-00000000000b';

  it('本文の /files/{ID}/ の ID を、重なりを除いて出てきた順に返す', () => {
    const markdown = `![図](/files/${a}/zu.png)\n\n[資料](/files/${b}/x.png) と ![もう一度](/files/${a}/zu.png)`;
    expect(attachmentIdsIn(markdown)).toEqual([a, b]);
  });

  it('attachmentPath で作った URL の ID を取り出せる', () => {
    expect(attachmentIdsIn(`![](${attachmentPath({ id: a, filename: 'a)(b/c.png' })})`)).toEqual([
      a,
    ]);
  });

  it('ID は小文字にそろえる', () => {
    expect(attachmentIdsIn(`/files/${a.toUpperCase()}/x.png`)).toEqual([a]);
  });

  it('UUID の形でないものと、ID のあとにスラッシュのないものは含めない', () => {
    expect(attachmentIdsIn(`/files/not-a-uuid/x.png /files/${a} /files/${a}x/y.png`)).toEqual([]);
  });
});

describe('isReadableContentType', () => {
  const office = 'application/vnd.openxmlformats-officedocument';

  it.each([
    'application/pdf',
    `${office}.wordprocessingml.document`,
    `${office}.presentationml.presentation`,
    'text/html',
    'text/plain',
  ])('%s は中身を読む', (contentType) => {
    expect(isReadableContentType(contentType)).toBe(true);
  });

  it.each([
    'image/png',
    'image/svg+xml',
    // Excel は新しい形式も読まない
    `${office}.spreadsheetml.sheet`,
    'application/msword',
    'application/vnd.ms-excel',
    'application/vnd.ms-powerpoint',
    // パスワードを掛けた Office ファイル
    'application/octet-stream',
  ])('%s は中身を読まない', (contentType) => {
    expect(isReadableContentType(contentType)).toBe(false);
  });
});

describe('normalizeContentText', () => {
  it('上限を超えた分を捨て、捨てたことが文字の数から分かる', () => {
    const long = normalizeContentText('a'.repeat(CONTENT_TEXT_MAX + 10));
    expect(long).toHaveLength(CONTENT_TEXT_MAX);
    expect(contentIsTruncated(long.length)).toBe(true);
  });

  it('上限より短ければ、そのまま返す', () => {
    const text = `\n${'a'.repeat(CONTENT_TEXT_MAX - 2)}`;
    expect(normalizeContentText(text)).toBe(text);
    expect(contentIsTruncated(text.length)).toBe(false);
  });

  it('文字の数はコードポイントで数え、サロゲートペアの間では切らない', () => {
    const text = `${'a'.repeat(CONTENT_TEXT_MAX - 1)}𠮷野`;
    expect(normalizeContentText(text).slice(-3)).toBe('a𠮷');
  });

  it('保存できない文字（U+0000）を除く', () => {
    expect(normalizeContentText('x\u0000y')).toBe('xy');
    expect(normalizeContentText('\u0000 ')).toBe('');
  });

  it('空白しかなければ、文字がないことにして空にする（全角の空白も）', () => {
    expect(normalizeContentText('\n\n \u3000\n')).toBe('');
  });
});

describe('newAttachmentWriters', () => {
  it('前の本文になかったファイルだけを、書いた人が書き入れたものにする', () => {
    const [a, b] = [1, 2].map((n) => `0195f4c2-0000-7000-8000-00000000000${n}`);
    const image = (id?: string) => `![図](/files/${id}/zu.png)`;
    expect(newAttachmentWriters(image(a), `${image(a)}${image(b)}${image(b)}`, 'u-1')).toEqual([
      { attachmentId: b, writerId: 'u-1' },
    ]);
    expect(newAttachmentWriters(image(a), '', 'u-1')).toEqual([]);
  });
});

describe('hasWritten', () => {
  const writers = [
    { attachmentId: 'a', writerId: 'u-other' },
    { attachmentId: 'b', writerId: 'u-owner' },
    { attachmentId: 'b', writerId: 'u-other' },
  ];
  it.each([
    ['a', 'u-other', true],
    ['a', 'u-owner', false],
    ['b', 'u-owner', true],
    ['b', 'u-other', true],
    // だれの記録もなければ、持ち主が書き入れたものとする
    ['none', 'u-owner', true],
    ['none', 'u-other', false],
  ])('ファイル %s を %s が書き入れたかは %s', (attachmentId, writerId, expected) => {
    expect(hasWritten({ ownerId: 'u-owner', writers }, { attachmentId, writerId })).toBe(expected);
  });
});
