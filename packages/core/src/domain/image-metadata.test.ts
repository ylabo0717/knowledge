import { describe, expect, it } from 'vitest';
import { stripImageMetadata } from './image-metadata.js';

type Part = number | string | Uint8Array | readonly number[];

/** 数（1 バイト）・文字（1 文字 1 バイト）・バイト列をつないだバイト列 */
const bytes = (...parts: Part[]) =>
  Uint8Array.from(
    parts.flatMap((p) =>
      typeof p === 'number'
        ? [p]
        : typeof p === 'string'
          ? [...p].map((c) => c.charCodeAt(0))
          : [...p],
    ),
  );

const u16be = (n: number) => [n >> 8, n & 0xff];
const u32be = (n: number) => [n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
const u32le = (n: number) => [...u32be(n)].reverse();

describe('stripImageMetadata: JPEG', () => {
  /** 印 marker のセグメント（FF・印・長さ・中身） */
  const segment = (marker: number, ...payload: Part[]) => {
    const body = bytes(...payload);
    return bytes(0xff, marker, ...u16be(body.length + 2), body);
  };

  /**
   * Exif（APP1）。IFD0 に、機種（Make）・撮った人（Artist）・orientation があれば Orientation と、
   * 位置情報の IFD（GPSInfo）を置く。little なら II（リトルエンディアン）、でなければ MM
   */
  const exif = ({ orientation, little = false }: { orientation?: number; little?: boolean }) => {
    const u16 = (n: number) => (little ? [...u16be(n)].reverse() : u16be(n));
    const u32 = (n: number) => (little ? u32le(n) : u32be(n));
    const entry = (tag: number, type: number, count: number, value: number[]) => [
      ...u16(tag),
      ...u16(type),
      ...u32(count),
      ...value,
      ...Array(4 - value.length).fill(0),
    ];
    const ifd0 = [
      entry(
        0x010f,
        2,
        4,
        [...'Pix\0'].map((c) => c.charCodeAt(0)),
      ),
      entry(
        0x013b,
        2,
        4,
        [...'Ann\0'].map((c) => c.charCodeAt(0)),
      ),
      ...(orientation === undefined ? [] : [entry(0x0112, 3, 1, u16(orientation))]),
    ];
    const gpsOffset = 8 + 2 + (ifd0.length + 1) * 12 + 4;
    const gps = [
      entry(
        0x0001,
        2,
        2,
        [...'N\0'].map((c) => c.charCodeAt(0)),
      ),
      entry(
        0x0003,
        2,
        2,
        [...'E\0'].map((c) => c.charCodeAt(0)),
      ),
    ];
    return segment(
      0xe1,
      'Exif\0\0',
      little ? 'II' : 'MM',
      ...u16(42),
      ...u32(8),
      ...u16(ifd0.length + 1),
      ...ifd0.flat(),
      ...entry(0x8825, 4, 1, u32(gpsOffset)),
      ...u32(0),
      ...u16(gps.length),
      ...gps.flat(),
      ...u32(0),
    );
  };

  /** 出力の offset にある APP1 の Exif の、IFD0 のタグと値（SHORT）と、次の IFD（縮小画像）の位置 */
  const readExif = (jpeg: Uint8Array, offset: number) => {
    expect([...jpeg.subarray(offset, offset + 2)]).toEqual([0xff, 0xe1]);
    const length = (jpeg[offset + 2] ?? 0) * 256 + (jpeg[offset + 3] ?? 0);
    const app1 = jpeg.subarray(offset, offset + 2 + length);
    expect(app1.subarray(4, 10)).toEqual(bytes('Exif\0\0'));
    const tiff = app1.subarray(10);
    const little = tiff[0] === 0x49;
    const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
    const ifd = view.getUint32(4, little);
    const count = view.getUint16(ifd, little);
    const tags = Array.from({ length: count }, (_, i) => [
      view.getUint16(ifd + 2 + i * 12, little),
      view.getUint16(ifd + 2 + i * 12 + 8, little),
    ]);
    return { tags, next: view.getUint32(ifd + 2 + count * 12, little), length: app1.length };
  };

  const SOI = bytes(0xff, 0xd8);
  const EOI = bytes(0xff, 0xd9);
  const jfif = segment(0xe0, 'JFIF\0', 1, 2, 0, 0, 1, 0, 1, 0, 0);
  const xmp = segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>GPS</x:xmpmeta>');
  const icc = segment(0xe2, 'ICC_PROFILE\0', 1, 1, 'profile');
  const mpf = segment(0xe2, 'MPF\0', 'MM', 0, 42);
  const c2pa = segment(0xeb, 'JP', 0, 1, 'jumb');
  const iptc = segment(0xed, 'Photoshop 3.0\0', '8BIM', 4, 4, 'by-line');
  const adobe = segment(0xee, 'Adobe', 0, 100, 0, 0, 0, 0, 1);
  const comment = segment(0xfe, 'taken at home');
  const dqt = segment(0xdb, 0, ...Array(64).fill(1));
  const sof = segment(0xc0, 8, 0, 16, 0, 16, 1, 1, 0x11, 0);
  const dht = segment(0xc4, 0, ...Array(16).fill(0));
  const sos = segment(0xda, 1, 1, 0, 0, 63, 0);
  /** 符号化されたデータ。0xFF は 0xFF 0x00 と書き、途中に RST0 の印がある */
  const scan = bytes(0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0x00);
  /** 画像のデータ（表・フレーム・スキャン）と EOI */
  const image = [dqt, sof, dht, sos, scan, EOI];

  it('Exif と XMP（APP1）、IPTC（APP13）、コメント（COM）、ほかの APPn を除き、JFIF・ICC・Adobe と画像のデータはそのまま残す', () => {
    const input = bytes(SOI, jfif, exif({}), xmp, icc, mpf, c2pa, iptc, adobe, comment, ...image);
    expect(stripImageMetadata(input, 'image/jpeg')).toEqual(bytes(SOI, jfif, icc, adobe, ...image));
  });

  it('知らない印（予約された JPGn など）と、JFIF でない APP0（JFXX の縮小画像など）・Adobe でない APP14 も除く', () => {
    const unknown = [0xf0, 0xfd, 0x02, 0xbf, 0xc8].map((marker) => segment(marker, 'GPS 35.6N'));
    const jfxx = segment(0xe0, 'JFXX\0', 0x10, 'thumbnail');
    const notAdobe = segment(0xee, 'Other', 'GPS 35.6N');
    const input = bytes(SOI, jfif, jfxx, notAdobe, ...unknown, ...image);
    expect(stripImageMetadata(input, 'image/jpeg')).toEqual(bytes(SOI, jfif, ...image));
  });

  it('リスタートの間隔（DRI）と算術符号の表（DAC）、ほかの種類のフレーム（SOF2 など）は残す', () => {
    const dri = segment(0xdd, 0, 4);
    const dac = segment(0xcc, 0, 0x11);
    const sof2 = segment(0xc2, 8, 0, 16, 0, 16, 1, 1, 0x11, 0);
    const input = bytes(SOI, dqt, dri, dac, sof2, dht, sos, scan, EOI);
    expect(stripImageMetadata(input, 'image/jpeg')).toEqual(input);
  });

  it('メタデータのない JPEG は、同じバイト列のまま', () => {
    const input = bytes(SOI, jfif, icc, ...image);
    expect(stripImageMetadata(input, 'image/jpeg')).toEqual(input);
  });

  it.each([
    ['MM', 6, false],
    ['II', 6, true],
    ['II', 8, true],
    ['MM', 3, false],
  ])(
    'Exif（%s）の Orientation が %d なら、Orientation だけを持つ Exif をもとの Exif の位置に置く',
    (_, orientation, little) => {
      const output = stripImageMetadata(
        bytes(SOI, jfif, exif({ orientation, little }), xmp, ...image),
        'image/jpeg',
      );
      if (output === null) throw new Error('除けなかった');

      const head = bytes(SOI, jfif);
      expect(output.subarray(0, head.length)).toEqual(head);
      const written = readExif(output, head.length);
      expect(written).toMatchObject({ tags: [[0x0112, orientation]], next: 0 });
      expect(output.subarray(head.length + written.length)).toEqual(bytes(...image));
    },
  );

  it('Orientation が 1 の Exif と、読めない Exif は、Exif ごと除く', () => {
    const broken = segment(0xe1, 'Exif\0\0', 'XX', 0, 42, 0xff);
    for (const app1 of [exif({ orientation: 1 }), broken]) {
      expect(stripImageMetadata(bytes(SOI, app1, ...image), 'image/jpeg')).toEqual(
        bytes(SOI, ...image),
      );
    }
  });

  it('プログレッシブの、スキャンのあいだの表は残し、そこにあるメタデータも除く', () => {
    const secondScan = bytes(0x78, 0xff, 0x00, 0x9a);
    const input = bytes(SOI, dqt, sof, dht, sos, scan, dht, comment, xmp, sos, secondScan, EOI);
    expect(stripImageMetadata(input, 'image/jpeg')).toEqual(
      bytes(SOI, dqt, sof, dht, sos, scan, dht, sos, secondScan, EOI),
    );
  });

  it('スキャンの中の、詰め物の 0xFF が前に付いた RST の印もデータの続きとして残す', () => {
    const padded = bytes(0x12, 0x34, 0xff, 0xff, 0xd0, 0x56);
    const input = bytes(SOI, dqt, sof, dht, sos, padded, EOI);
    expect(stripImageMetadata(input, 'image/jpeg')).toEqual(input);
  });

  it.each([
    ['残すものだけ', [bytes(0xff, 0xdb, 0, 2)]],
    ['残すものと除くものが交互に', [bytes(0xff, 0xdb, 0, 2), bytes(0xff, 0xfe, 0, 2)]],
  ])('小さなセグメントが大量に並んでも（%s）、残すものだけを順に残す', (_, pattern) => {
    // 速さ（20 MiB を 1 秒ほどで除ける）は image-metadata.bench.ts で測る。ここでは並びの正しさだけを確かめる
    const unit = bytes(...pattern);
    const repeat = 10_000;
    const input = bytes(SOI, ...Array.from({ length: repeat }, () => unit), EOI);
    const kept = pattern[0] ?? [];
    expect(stripImageMetadata(input, 'image/jpeg')).toEqual(
      bytes(SOI, ...Array.from({ length: repeat }, () => kept), EOI),
    );
  });

  it('階層型の DHP も、ほかの階層型の印と同じく残す', () => {
    const dhp = segment(0xde, 8, 0, 16, 0, 16, 1, 1, 0x11, 0);
    const input = bytes(
      SOI,
      dqt,
      dhp,
      segment(0xc5, 8, 0, 16, 0, 16, 1, 1, 0x11, 0),
      dht,
      sos,
      scan,
      EOI,
    );
    expect(stripImageMetadata(input, 'image/jpeg')).toEqual(input);
  });

  it('EOI のあとに続くもの（Exif を持つ 2 枚目の画像など）は除く', () => {
    const input = bytes(SOI, jfif, ...image, SOI, exif({ orientation: 6 }), ...image);
    expect(stripImageMetadata(input, 'image/jpeg')).toEqual(bytes(SOI, jfif, ...image));
  });

  it.each([
    ['セグメントの長さがファイルを越える', bytes(SOI, jfif.subarray(0, 10))],
    ['セグメントの長さが 2 より短い', bytes(SOI, 0xff, 0xe0, 0, 1, ...image)],
    ['EOI の前で切れた', bytes(SOI, jfif, dqt, sof, dht, sos, scan)],
    ['セグメントのあいだに印でないバイトがある', bytes(SOI, jfif, 0x00, ...image)],
    ['スキャンの外に RST の印がある', bytes(SOI, jfif, 0xff, 0xd0, ...image)],
  ])('%s JPEG は除ききれないので null', (_, input) => {
    expect(stripImageMetadata(input, 'image/jpeg')).toBeNull();
  });
});

describe('stripImageMetadata: PNG', () => {
  const SIGNATURE = bytes(0x89, 'PNG', 0x0d, 0x0a, 0x1a, 0x0a);
  let crc = 0;
  /** type のチャンク（長さ・種類・中身・CRC）。CRC は確かめないので、チャンクごとに違う値にしておく */
  const chunk = (type: string, ...data: Part[]) => {
    const body = bytes(...data);
    crc += 1;
    return bytes(...u32be(body.length), type, body, ...u32be(crc));
  };

  const ihdr = chunk('IHDR', ...u32be(1), ...u32be(1), 8, 6, 0, 0, 0);
  const iccp = chunk('iCCP', 'sRGB\0', 0, 'profile');
  const phys = chunk('pHYs', ...u32be(2835), ...u32be(2835), 1);
  const actl = chunk('acTL', ...u32be(2), ...u32be(0));
  const fctl = chunk('fcTL', ...Array(26).fill(0));
  const idat = chunk('IDAT', 0x78, 0x9c, 0x63, 0x60);
  const fdat = chunk('fdAT', ...u32be(1), 0x78, 0x9c);
  const iend = chunk('IEND');

  it('eXIf・tEXt・zTXt・iTXt と、見た目に関わらないほかのチャンクを除き、残すチャンクは CRC ごとそのまま', () => {
    const input = bytes(
      SIGNATURE,
      ihdr,
      chunk('eXIf', 'MM', 0, 42),
      iccp,
      chunk('tEXt', 'Author\0Ann'),
      chunk('zTXt', 'Comment\0', 0, 0x78),
      chunk('iTXt', 'XML:com.adobe.xmp\0', 0, 0, '\0\0<x:xmpmeta/>'),
      chunk('tIME', 0x07, 0xea, 11, 28, 10, 0, 0),
      chunk('caBX', 'jumb'),
      phys,
      actl,
      fctl,
      idat,
      fdat,
      iend,
      'trailing',
    );
    expect(stripImageMetadata(input, 'image/png')).toEqual(
      bytes(SIGNATURE, ihdr, iccp, phys, actl, fctl, idat, fdat, iend),
    );
  });

  it('メタデータのない PNG は、同じバイト列のまま', () => {
    const input = bytes(SIGNATURE, ihdr, idat, iend);
    expect(stripImageMetadata(input, 'image/png')).toEqual(input);
  });

  it.each([
    ['チャンクの長さがファイルを越える', bytes(SIGNATURE, ihdr, idat.subarray(0, 10))],
    ['IEND の前で切れた', bytes(SIGNATURE, ihdr, idat)],
  ])('%s PNG は除ききれないので null', (_, input) => {
    expect(stripImageMetadata(input, 'image/png')).toBeNull();
  });
});

describe('stripImageMetadata: WebP', () => {
  /** type のチャンク（FourCC・大きさ・中身。大きさが奇数なら 1 バイト足す） */
  const chunk = (type: string, ...data: Part[]) => {
    const body = bytes(...data);
    return bytes(type, ...u32le(body.length), body, ...(body.length % 2 ? [0] : []));
  };
  const riff = (...chunks: Uint8Array[]) => {
    const body = bytes('WEBP', ...chunks);
    return bytes('RIFF', ...u32le(body.length), body);
  };
  /** VP8X。flags は ICC（0x20）・アルファ（0x10）・EXIF（0x08）・XMP（0x04）・アニメーション（0x02） */
  const vp8x = (flags: number) => chunk('VP8X', flags, 0, 0, 0, 0, 0, 0, 0, 0, 0);

  const iccp = chunk('ICCP', 'profile');
  const alph = chunk('ALPH', 0, 1, 2);
  const vp8 = chunk('VP8 ', 0x9d, 0x01, 0x2a, 1, 0, 1, 0);
  const anim = chunk('ANIM', 0, 0, 0, 0, 0, 0);
  const anmf = chunk('ANMF', ...Array(16).fill(0), vp8);

  it('拡張形式の EXIF と XMP を除き、VP8X の EXIF と XMP の印を消して、RIFF の大きさを直す', () => {
    const input = bytes(
      riff(
        vp8x(0x20 | 0x10 | 0x08 | 0x04),
        iccp,
        alph,
        vp8,
        chunk('EXIF', 'MM', 0, 42),
        chunk('XMP ', '<x:xmpmeta/>'),
        chunk('C2PA', 'jumb'),
      ),
      'trailing',
    );
    expect(stripImageMetadata(input, 'image/webp')).toEqual(
      riff(vp8x(0x20 | 0x10), iccp, alph, vp8),
    );
  });

  it('アニメーションの ANIM と ANMF は残す', () => {
    const input = riff(vp8x(0x02 | 0x08), anim, anmf, anmf, chunk('EXIF', 'II', 42, 0));
    expect(stripImageMetadata(input, 'image/webp')).toEqual(riff(vp8x(0x02), anim, anmf, anmf));
  });

  it('ANMF のフレームの中も、画像（ALPH・VP8・VP8L）のほかは除き、ANMF の大きさを直す', () => {
    const frameHead = Array(16).fill(0);
    const input = riff(
      vp8x(0x02),
      anim,
      chunk('ANMF', ...frameHead, alph, vp8, chunk('EXIF', 'GPS 35.6N')),
    );
    expect(stripImageMetadata(input, 'image/webp')).toEqual(
      riff(vp8x(0x02), anim, chunk('ANMF', ...frameHead, alph, vp8)),
    );
  });

  it('VP8 だけの単純な WebP は、同じバイト列のまま', () => {
    const input = riff(vp8);
    expect(stripImageMetadata(input, 'image/webp')).toEqual(input);
  });

  it.each([
    ['RIFF の大きさがファイルを越える', riff(vp8).subarray(0, 20)],
    [
      'チャンクの大きさが RIFF を越える',
      bytes('RIFF', ...u32le(4 + 8 + 4), 'WEBP', 'VP8 ', ...u32le(100), 0, 0, 0, 0),
    ],
    ['VP8X の大きさが 10 バイトでない', riff(chunk('VP8X', 0x08, 0, 0), vp8)],
  ])('%s WebP は除ききれないので null', (_, input) => {
    expect(stripImageMetadata(input, 'image/webp')).toBeNull();
  });
});

describe('stripImageMetadata: GIF', () => {
  /** 1 つの色の表（2 色）を持つ、論理画面の記述子までの先頭 */
  const head = bytes('GIF89a', 1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 0xff, 0xff, 0xff);
  /** データの部分ブロック（大きさ・中身）を並べ、大きさ 0 で閉じる */
  const blocks = (...data: string[]) => [...data.flatMap((d) => [d.length, d]), 0];
  const application = (identifier: string, ...data: string[]) =>
    bytes(0x21, 0xff, ...blocks(identifier, ...data));
  const looping = application('NETSCAPE2.0', '\x01\x00\x00');
  const animexts = application('ANIMEXTS1.0', '\x01\x00\x00');
  const control = bytes(0x21, 0xf9, ...blocks('\x04\x00\x00\x00'));
  /** 2 色の色の表を持つ画像の記述子と、画像のデータ */
  const frame = bytes(
    0x2c,
    0,
    0,
    0,
    0,
    1,
    0,
    1,
    0,
    0x80,
    0,
    0,
    0,
    0xff,
    0,
    0,
    2,
    ...blocks('\x02\x44\x01'),
  );
  const TRAILER = bytes(0x3b);

  it('コメントと、NETSCAPE2.0・ANIMEXTS1.0 以外のアプリケーション拡張（XMP など）を除き、繰り返しと画像はそのまま残す', () => {
    const input = bytes(
      head,
      looping,
      application('XMP DataXMP', '<x:xmpmeta>', 'GPS</x:xmpmeta>'),
      bytes(0x21, 0xfe, ...blocks('taken at home')),
      control,
      frame,
      animexts,
      bytes(0x21, 0x01, ...blocks('\x00'.repeat(12), 'text')),
      control,
      frame,
      TRAILER,
      'trailing',
    );
    expect(stripImageMetadata(input, 'image/gif')).toEqual(
      bytes(head, looping, control, frame, animexts, control, frame, TRAILER),
    );
  });

  it('繰り返しのアプリケーション拡張は、繰り返しの回数のブロックだけを残す', () => {
    const input = bytes(
      head,
      application('NETSCAPE2.0', 'GPS 35.6N', '\x01\x05\x00', '\x02\x00\x10\x00\x00'),
      application('ANIMEXTS1.0', 'GPS 35.6N'),
      control,
      frame,
      TRAILER,
    );
    expect(stripImageMetadata(input, 'image/gif')).toEqual(
      bytes(head, application('NETSCAPE2.0', '\x01\x05\x00'), control, frame, TRAILER),
    );
  });

  it('メタデータのない GIF は、同じバイト列のまま', () => {
    const input = bytes(head, looping, control, frame, TRAILER);
    expect(stripImageMetadata(input, 'image/gif')).toEqual(input);
  });

  it.each([
    ['トレーラーがない', bytes(head, control, frame, frame)],
    ['次のコマの途中で切れた', bytes(head, control, frame, frame, frame.subarray(0, -2))],
    ['次のコマの色の表の途中で切れた', bytes(head, control, frame, frame, frame.subarray(0, 12))],
    ['コメントの途中で切れた', bytes(head, control, frame, frame, 0x21, 0xfe, 20, 'GPS')],
    [
      '余分な 0 と、そのあとにコメントがある',
      bytes(head, control, frame, frame, 0, 0x21, 0xfe, ...blocks('GPS'), TRAILER),
    ],
    ['知らないブロックがある', bytes(head, control, frame, frame, 0x99, 'GPS', TRAILER)],
  ])('%s GIF は、最後までたどれたコマまでを残して閉じる', (_, input) => {
    expect(stripImageMetadata(input, 'image/gif')).toEqual(
      bytes(head, control, frame, frame, TRAILER),
    );
  });

  it.each([
    ['最初のコマの途中で切れた', bytes(head, control, frame.subarray(0, -2))],
    ['最初のコマの前に知らないブロックがある', bytes(head, 0x99, frame, TRAILER)],
    ['コマのない', bytes(head, looping, TRAILER)],
    ['色の表の途中で切れた', head.subarray(0, 15)],
  ])('%s GIF は、描けるコマがないので null', (_, input) => {
    expect(stripImageMetadata(input, 'image/gif')).toBeNull();
  });
});
