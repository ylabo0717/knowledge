import { describe, expect, it } from 'vitest';
import { detectAttachmentType } from './attachment.js';
import { stripVideoMetadata, videoSize } from './video.js';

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
const u32 = (n: number) => [n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
const zeros = (length: number) => new Uint8Array(length);
const latin1 = (b: Uint8Array | null) => String.fromCharCode(...(b ?? []));

describe('MP4・MOV', () => {
  const box = (type: string, ...payload: Part[]) => {
    const body = bytes(...payload);
    return bytes(u32(body.length + 8), type, body);
  };
  const ftyp = (brand = 'isom') => box('ftyp', brand, u32(0), brand);

  const UPRIGHT = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000];
  const QUARTER = [0, 0x10000, 0, 0xffff0000, 0, 0, 0, 0, 0x40000000];
  /** 版と旗・日時 2 つ（TIME）・そのほか・行列・縦横 */
  const tkhd = (width: number, height: number, matrix = UPRIGHT) =>
    box(
      'tkhd',
      u32(3),
      'TIMETIME',
      zeros(28),
      matrix.flatMap(u32),
      u32(width << 16),
      u32(height << 16),
    );

  /** 種類が handler のトラック。中身は at から始まる samples バイトずつのかたまり */
  const trak = (handler: string, { at = 0, sizes = [] as number[], head = tkhd(0, 0) } = {}) =>
    box(
      'trak',
      head,
      box(
        'mdia',
        box('mdhd', u32(0), 'TIMETIME', zeros(12)),
        box('hdlr', u32(0), u32(0), handler, zeros(12), 'CAMERA-NAME\0'),
        box(
          'minf',
          box(
            'stbl',
            box('stsc', u32(0), u32(1), u32(1), u32(1), u32(1)),
            box('stsz', u32(0), u32(0), u32(sizes.length), sizes.flatMap(u32)),
            box(
              'stco',
              u32(0),
              u32(sizes.length),
              sizes.flatMap((_, i) => u32(at + sizes.slice(0, i).reduce((a, b) => a + b, 0))),
            ),
          ),
        ),
      ),
      box('udta', 'TRACK-SECRET'),
    );
  const video = (width = 640, height = 360, matrix = UPRIGHT) =>
    trak('vide', { head: tkhd(width, height, matrix) });
  const moov = (...parts: Part[]) =>
    box('moov', box('mvhd', u32(0), 'TIMETIME', zeros(80)), ...parts);
  const mp4 = (...parts: Part[]) => bytes(ftyp(), moov(video(), ...parts), box('mdat', 'FRAMES'));

  it('映像のある MP4 と MOV を、先頭の印から見分ける。ftyp のない古い MOV も受け付ける', () => {
    expect(detectAttachmentType(mp4())).toBe('video/mp4');
    expect(detectAttachmentType(bytes(ftyp('qt  '), moov(video())))).toBe('video/quicktime');
    expect(detectAttachmentType(bytes(box('mdat', 'FRAMES'), moov(video())))).toBe(
      'video/quicktime',
    );
  });

  it('映像のないもの（音声だけ、HEIC の画像、索引の届いていないもの）と、似た始まりのテキストは動画にしない', () => {
    expect(detectAttachmentType(bytes(ftyp('M4A '), moov(trak('soun'))))).toBeNull();
    expect(detectAttachmentType(bytes(ftyp('heic'), box('meta', zeros(4))))).toBeNull();
    expect(detectAttachmentType(bytes(ftyp(), box('mdat', 'FRAMES')))).toBeNull();
    expect(detectAttachmentType(bytes('ABCDftyp isom moov'))).toBe('text/plain');
  });

  it('縦横は映像のトラックのもの。横倒しに回して出すもの（携帯電話の縦の動画）は入れ替える', () => {
    const size = (...traks: Uint8Array[]) => videoSize(bytes(ftyp(), moov(...traks)), 'video/mp4');
    expect(size(trak('soun'), video(1920, 1080))).toEqual({ width: 1920, height: 1080 });
    expect(size(video(1920, 1080, QUARTER))).toEqual({ width: 1080, height: 1920 });
    expect(size(video(0, 0))).toBeNull();
  });

  it('場所・題・機器の名前・日時を消す。大きさと、映像の入った場所は変えない', () => {
    const source = mp4(box('udta', box('\xa9xyz', '+35.1+139.2/')), box('meta', 'MODEL-SECRET'));
    const before = source.slice();
    const out = stripVideoMetadata(source, 'video/mp4');
    expect(out).toHaveLength(source.length);
    expect(latin1(out)).not.toMatch(/SECRET|CAMERA|TIME|\+35/);
    expect(latin1(out).indexOf('FRAMES')).toBe(latin1(source).indexOf('FRAMES'));
    expect(videoSize(out ?? zeros(0), 'video/mp4')).toEqual({ width: 640, height: 360 });
    expect(source).toEqual(before);
  });

  it('ファイルの全体に付いた、知らない箱と、箱の形でない終わりの部分も消す', () => {
    const uuid = box('uuid', 'XMP-SECRET');
    const out = stripVideoMetadata(
      bytes(mp4(), uuid, mp4().subarray(0, 0), 'TAIL-SECRET'),
      'video/mp4',
    );
    expect(latin1(out)).toContain('FRAMES');
    expect(latin1(out)).not.toContain('SECRET');
  });

  it('壊れた箱の後ろに残すものが続いていれば、消さずに断る', () => {
    const strip = (...parts: Part[]) => stripVideoMetadata(bytes(...parts), 'video/mp4');
    const media = box('mdat', 'FRAMES');
    for (const size of [4, 9999]) {
      expect(strip(ftyp(), moov(video()), u32(size), 'uuid', media)).toBeNull();
      expect(strip(ftyp(), moov(video()), u32(size), 'uuid', media.subarray(0, -2))).toBeNull();
      expect(strip(ftyp(), moov(video(), u32(size), 'udta', trak('soun')), media)).toBeNull();
    }
    // 残すものが続いていなければ、消すだけ
    expect(latin1(strip(ftyp(), moov(video()), media, u32(4), 'uuid', 'SECRET'))).toMatch(
      /FRAMES\0+$/,
    );
  });

  it('映像と音声のほかのトラックは、中身（時刻ごとの位置情報など）ごと消す', () => {
    const data = 'FRAMESGPS1GPS22SOUND';
    const at = ftyp().length + 8 + data.indexOf('GPS1');
    const source = bytes(
      ftyp(),
      box('mdat', data),
      moov(video(), trak('soun'), trak('meta', { at, sizes: [4, 5] })),
    );
    const out = latin1(stripVideoMetadata(source, 'video/mp4'));
    expect(out).toContain(`FRAMES${'\0'.repeat(9)}SOUND`);
    expect(out).toContain('vide');
    expect(out).toContain('soun');
    expect(out).not.toContain('meta');
  });

  it('ファイルの全体にある、ほかの箱の場所を空けておく箱（wide）の中身も消す', () => {
    const source = bytes(box('wide', 'SECRET'), box('mdat', 'FRAMES'), moov(video()));
    const out = stripVideoMetadata(source, 'video/quicktime') ?? zeros(0);
    expect(latin1(out)).not.toContain('SECRET');
    expect(detectAttachmentType(out)).toBe('video/quicktime');
  });

  it('種類や中身の場所の箱が 1 つのトラックに 2 つあれば、どちらを使うかが再生する側で変わるので null', () => {
    const hdlr = (handler: string) => box('hdlr', u32(0), u32(0), handler, zeros(12));
    const twoKinds = box('trak', tkhd(0, 0), box('mdia', hdlr('soun'), hdlr('meta')));
    expect(stripVideoMetadata(mp4(twoKinds), 'video/mp4')).toBeNull();
    const table = box('stco', u32(0), u32(0));
    const stbl = box('mdia', hdlr('meta'), box('minf', box('stbl', table, table)));
    expect(stripVideoMetadata(mp4(box('trak', stbl)), 'video/mp4')).toBeNull();
  });

  it('途中で切れているものと、消すトラックの表が壊れているもの（同じ場所を限りなく指すものも）は、除ききれないので null', () => {
    const strip = (source: Uint8Array) => stripVideoMetadata(source, 'video/mp4');
    expect(strip(mp4().subarray(0, -2))).toBeNull();
    expect(strip(mp4(trak('meta', { at: 0, sizes: [0xffffff, 0xffffff] })))).toBeNull();
    // トラックを並べて、同じ場所を何度も指す
    const over = trak('meta', { at: 0, sizes: [600] });
    expect(strip(mp4(over))).not.toBeNull();
    expect(strip(mp4(...Array.from({ length: 9 }, () => over)))).toBeNull();
    // 分けて記録したものは、消すトラックの中身の場所が moof の側にある
    expect(strip(bytes(mp4(trak('meta')), box('moof')))).toBeNull();
    expect(strip(bytes(mp4(), box('moof')))).not.toBeNull();
    // stsz を読めない
    const broken = latin1(trak('meta', { sizes: [4] })).replace('stsz', 'zzzz');
    expect(strip(mp4(broken))).toBeNull();
  });
});

describe('WebM', () => {
  const size8 = (n: number) => [1, 0, 0, 0, ...u32(n)];
  const element = (id: readonly number[], ...payload: Part[]) => {
    const body = bytes(...payload);
    return bytes(id, size8(body.length), body);
  };
  const EBML = [0x1a, 0x45, 0xdf, 0xa3];
  const SEGMENT = [0x18, 0x53, 0x80, 0x67];
  const INFO = [0x15, 0x49, 0xa9, 0x66];
  const TRACKS = [0x16, 0x54, 0xae, 0x6b];
  const CLUSTER = [0x1f, 0x43, 0xb6, 0x75];
  const TAGS = [0x12, 0x54, 0xc3, 0x67];
  const OPEN = [1, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];

  const head = (type = 'webm') => element(EBML, element([0x42, 0x82], type));
  const pixels = (id: readonly number[], n: number) => element(id, [n >> 8, n & 0xff]);
  const tracks = (...video: Part[]) =>
    element(
      TRACKS,
      element([0xae], element([0xd7], 1), element([0x83], 2), element([0x86], 'A_OPUS')),
      element(
        [0xae],
        element([0xd7], 2),
        element([0x83], 1),
        element([0x53, 0x6e], 'NAME-SECRET'),
        element([0xe0], pixels([0xb0], 640), pixels([0xba], 360), ...video),
      ),
      element([0xae], element([0xd7], 3), element([0x83], 0x11), element([0x86], 'S_TEXT-SECRET')),
    );
  const info = element(
    INFO,
    element([0x7b, 0xa9], 'TITLE-SECRET'),
    element([0x44, 0x61], 'DATESECR'),
    element([0x4d, 0x80], 'muxer'),
  );
  /** トラック track のかたまり。番号のあとに時刻と旗の 3 バイトが続く */
  const block = (track: number, data: string) => element([0xa3], 0x80 + track, zeros(3), data);
  const tags = element(TAGS, 'TAG-SECRET', zeros(200));
  const webm = (...parts: Part[]) => bytes(head(), element(SEGMENT, info, tracks(), ...parts));

  it('映像のある WebM だけを動画にする。ほかの Matroska と、音声だけのものは受け付けない', () => {
    expect(detectAttachmentType(webm())).toBe('video/webm');
    expect(detectAttachmentType(bytes(head('matroska'), element(SEGMENT, tracks())))).toBeNull();
    expect(detectAttachmentType(bytes(head(), element(SEGMENT, element(TRACKS))))).toBeNull();
  });

  it('縦横は、見せるときの縦横（ピクセル）が書いてあればそちら、なければ映像のもの', () => {
    const size = (...video: Part[]) =>
      videoSize(bytes(head(), element(SEGMENT, tracks(...video))), 'video/webm');
    const display = [pixels([0x54, 0xb0], 480), pixels([0x54, 0xba], 270)];
    expect(size()).toEqual({ width: 640, height: 360 });
    expect(size(...display)).toEqual({ width: 480, height: 270 });
    // 単位が比（3）なら、ピクセルではない
    expect(size(...display, element([0x54, 0xb2], 3))).toEqual({ width: 640, height: 360 });
  });

  it('題・日時・タグを、大きさを変えずに消す', () => {
    const source = webm(element(CLUSTER, block(2, 'FRAMES')), tags, element(TAGS, 'S'));
    const out = stripVideoMetadata(source, 'video/webm');
    expect(out).toHaveLength(source.length);
    expect(latin1(out)).not.toContain('SECR');
    expect(latin1(out)).toContain('FRAMES');
    expect(latin1(out)).toContain('muxer');
    expect(videoSize(out ?? zeros(0), 'video/webm')).toEqual({ width: 640, height: 360 });
    // 消したところは、正しい空きの要素になっている（もう一度たどっても同じになる）
    expect(stripVideoMetadata(out ?? zeros(0), 'video/webm')).toEqual(out);
  });

  it('録画しながら書いた、大きさを決めていないものも、最後までたどる', () => {
    const cluster = bytes(CLUSTER, OPEN, block(2, 'FRAMES'));
    const source = bytes(head(), SEGMENT, OPEN, info, tracks(), cluster, cluster, tags);
    expect(detectAttachmentType(source)).toBe('video/webm');
    const out = latin1(stripVideoMetadata(source, 'video/webm'));
    expect(out.match(/FRAMES/g)).toHaveLength(2);
    expect(out).not.toContain('SECR');
  });

  it('字幕などのトラックは、かたまりごと消す', () => {
    const simple = (track: number, data: string) => element([0xa1], 0x80 + track, zeros(3), data);
    const group = (track: number, data: string) => element([0xa0], simple(track, data));
    const cluster = element(
      CLUSTER,
      element([0xe7], 0),
      ...[block(3, 'GPS-SECRET'), block(2, 'FRAMES'), block(1, 'SOUND')],
      ...[group(3, 'GPS-SECRET'), group(2, 'MORE')],
      // 知らない要素と、消すトラックの 2 つ目のかたまりを足したもの
      element([0xa0], simple(2, 'LAST'), simple(3, 'GPS-SECRET'), element([0x4a, 0xaa], 'SECRET')),
    );
    const out = latin1(stripVideoMetadata(webm(cluster), 'video/webm'));
    expect(out).not.toContain('SECRET');
    for (const kept of ['FRAMES', 'SOUND', 'MORE', 'LAST', 'A_OPUS']) expect(out).toContain(kept);
  });

  it('種類の名前が長すぎるものは、動画でない', () => {
    expect(detectAttachmentType(head('w'.repeat(500_000)))).toBeNull();
  });

  it('つないだもの（トラックの番号の意味が途中で変わる）は、残すものを取り違えるので null', () => {
    const one = webm(element(CLUSTER, block(2, 'FRAMES')));
    expect(stripVideoMetadata(bytes(one, one), 'video/webm')).toBeNull();
    expect(stripVideoMetadata(webm(tracks()), 'video/webm')).toBeNull();
    // 録画しながら書いた（大きさを決めていない）もの。2 つ目は 1 つ目の中に続いて見える
    const cluster = bytes(CLUSTER, OPEN, block(2, 'FRAMES'));
    const recorded = bytes(head(), SEGMENT, OPEN, info, tracks(), cluster);
    expect(stripVideoMetadata(recorded, 'video/webm')).not.toBeNull();
    expect(stripVideoMetadata(bytes(recorded, recorded), 'video/webm')).toBeNull();
  });

  it('壊れた要素の後ろに残すものが続いていれば、消さずに断る。余計なものだけなら消す', () => {
    const cluster = element(CLUSTER, block(2, 'FRAMES'));
    const broken = [0xec, 0x01, 0x7f, 0, 0, 0, 0, 0, 0];
    expect(stripVideoMetadata(webm(broken, cluster), 'video/webm')).toBeNull();
    expect(
      stripVideoMetadata(webm(element(CLUSTER, broken, block(2, 'FRAMES'))), 'video/webm'),
    ).toBeNull();
    const out = stripVideoMetadata(bytes(webm(cluster), broken, 'TAIL-SECRET'), 'video/webm');
    expect(latin1(out)).toContain('FRAMES');
    expect(latin1(out)).not.toContain('TAIL');
  });

  it('1 つのトラックに番号か種類が 2 つあれば、どちらを使うかが再生する側で変わるので null', () => {
    const track = (...parts: Uint8Array[]) => element([0xae], ...parts);
    const [number, kind] = [(n: number) => element([0xd7], n), (n: number) => element([0x83], n)];
    const film = track(number(1), kind(1), element([0xe0], pixels([0xb0], 640)));
    const strip = (other: Uint8Array, at: number) =>
      stripVideoMetadata(
        bytes(
          head(),
          element(SEGMENT, element(TRACKS, film, other), element(CLUSTER, block(at, 'GPS-SECRET'))),
        ),
        'video/webm',
      );
    expect(strip(track(number(5), kind(0x11)), 1)).not.toBeNull();
    expect(strip(track(number(5), number(1), kind(0x11)), 1)).toBeNull();
    expect(strip(track(number(3), kind(1), kind(0x11)), 3)).toBeNull();
  });

  it('トラックの番号が重なるものは、字幕などのかたまりを見分けられないので null', () => {
    const same = element(
      TRACKS,
      element([0xae], element([0xd7], 1), element([0x83], 1), element([0xe0], pixels([0xb0], 640))),
      element([0xae], element([0xd7], 1), element([0x83], 0x11)),
    );
    const source = bytes(head(), element(SEGMENT, same, element(CLUSTER, block(1, 'GPS-SECRET'))));
    expect(stripVideoMetadata(source, 'video/webm')).toBeNull();
  });

  it('箱が多すぎるものは、クラスターに分けてあっても、たどりきらずに断る', () => {
    const filler = new Uint8Array(1_200_000).map((_, i) => (i % 2 === 0 ? 0xec : 0x80));
    const cluster = bytes(CLUSTER, OPEN, filler);
    expect(stripVideoMetadata(webm(cluster), 'video/webm')).not.toBeNull();
    expect(stripVideoMetadata(webm(cluster, cluster), 'video/webm')).toBeNull();
  });

  it('大きさを決めていないクラスターが大量に並んでいても、たどりきる', () => {
    const cluster = bytes(CLUSTER, OPEN);
    const clusters = Uint8Array.from(
      { length: cluster.length * 20_000 },
      (_, i) => cluster[i % cluster.length] ?? 0,
    );
    const source = bytes(head(), SEGMENT, OPEN, info, tracks(), clusters);
    expect(stripVideoMetadata(source, 'video/webm')).toHaveLength(source.length);
  });

  it('途中で切れているものは null', () => {
    expect(
      stripVideoMetadata(webm(element(CLUSTER, block(2, 'FRAMES'))).subarray(0, -2), 'video/webm'),
    ).toBeNull();
  });
});
