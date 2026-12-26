import { uint } from './bytes.js';
import { type ImageSize, validSize } from './size.js';

/**
 * 動画のファイル。中身を描かず、箱（MP4・MOV のボックス、WebM の要素）の並びだけを読んで、
 * 種類と縦横を見分け、いつ・どこで・何で撮ったかを示しうる情報を除く
 */

/** 受け付ける動画の種類 */
const VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'] as const;

export type VideoContentType = (typeof VIDEO_TYPES)[number];

export const isVideoType = (contentType: string): contentType is VideoContentType =>
  (VIDEO_TYPES as readonly string[]).includes(contentType);

/** 箱。start から end までが全体で、中身は payload から始まる。type は MP4 の 4 文字か、WebM の要素の ID（16 進数） */
interface Box {
  type: string;
  start: number;
  payload: number;
  end: number;
}

const text = (bytes: Uint8Array, start: number, end: number) =>
  String.fromCharCode(...bytes.subarray(start, end));

/** 箱の並びの読み方。at から始まる箱を返す。終わりが to を超えるか、箱の形でなければ end は NaN */
type ReadBox = (file: BoxFile, at: number, to: number) => Box;

/** 箱が並んだファイル。left は、あと何個の箱をたどってよいか。負なら、上限に当たってたどりきれなかった */
interface BoxFile {
  bytes: Uint8Array;
  read: ReadBox;
  /** 種類の名前を、ファイルに書いてある 4 バイトの整数にする。4 バイトでないものは、偶然の並びと見分けられないので null */
  codeOf: (type: string) => number | null;
  left: number;
  /** 1 つしかないはずの箱が 2 つ以上あった（sole）。どちらを使うかは再生する側で変わるので、消すものを決められない */
  ambiguous: boolean;
}

/**
 * 1 つのファイルでたどる箱の数の上限。小さな箱で埋めたファイルで、ほかの要求を長く待たせない。
 * WebM は映像と音声の細かいかたまりごとに箱がある。20 ミリ秒ごとの音声なら、10 時間分でこの数になる
 */
const MAX_BOXES = 2_000_000;

const mp4File = (bytes: Uint8Array): BoxFile => ({
  bytes,
  read: readBox,
  codeOf: (type) => [...type].reduce((code, char) => code * 0x100 + char.charCodeAt(0), 0),
  left: MAX_BOXES,
  ambiguous: false,
});
const webmFile = (bytes: Uint8Array): BoxFile => ({
  bytes,
  read: readElement,
  codeOf: (type) => (type.length === 8 ? Number.parseInt(type, 16) : null),
  left: MAX_BOXES,
  ambiguous: false,
});

/** from から to までに並ぶ箱。正しい箱でないものか上限に当たったら、そこでやめる。大量に並んでも溜めないよう、1 つずつ返す */
function* boxesIn(file: BoxFile, from: number, to: number): Generator<Box> {
  let at = from;
  while (at < to && --file.left >= 0) {
    const box = file.read(file, at, to);
    if (!(box.end <= to)) return;
    yield box;
    at = box.end;
  }
}

/** parent の中の type の箱 */
function* children(file: BoxFile, parent: Box, type: string): Generator<Box> {
  for (const box of boxesIn(file, parent.payload, parent.end)) {
    if (box.type === type) yield box;
  }
}

/** root から path の順に、それぞれ最初の箱をたどる。なければ null */
function descend(file: BoxFile, root: Box, path: string[]): Box | null {
  let box = root;
  for (const type of path) {
    const next = children(file, box, type).next();
    if (next.done) return null;
    box = next.value;
  }
  return box;
}

/** root から path の順に、1 つしかないはずの箱をたどる。なければ null。2 つ以上あれば最初の箱を返し、file に印を付ける */
function sole(file: BoxFile, root: Box, path: string[]): Box | null {
  let box = root;
  for (const type of path) {
    const [first, second] = children(file, box, type);
    if (first === undefined) return null;
    if (second !== undefined) file.ambiguous = true;
    box = first;
  }
  return box;
}

const whole = (bytes: Uint8Array): Box => ({ type: '', start: 0, payload: 0, end: bytes.length });

/** from から to までに、types の箱が続いているかもしれないか。箱の並びが壊れた所なので、場所を決めずに種類の名前を探す */
function mayHold(file: BoxFile, from: number, to: number, types: readonly string[]): boolean {
  const codes = new Set<number>();
  // 後ろに何百 MiB の余計なものが付いていても長く待たせないよう、始まりの 1 バイトで先に絞る
  const starts = new Uint8Array(256);
  for (const type of types) {
    const code = file.codeOf(type);
    if (code === null) return true;
    codes.add(code);
    starts[code >>> 24] = 1;
  }
  for (let at = from; at + 4 <= to; at++) {
    if (starts[file.bytes[at] ?? 0] === 1 && codes.has(uint(file.bytes, at, 4))) return true;
  }
  return false;
}

/** 箱を入れる箱ごとの、残す箱。ここに名前のある箱は中もたどり、ない箱は中身をそのまま残す。'' はファイルの全体 */
type Kept = Record<string, readonly string[]>;

/**
 * file の中から、残す箱（kept）でないものを消す。ほかの場所の位置を書いた表がずれないよう、大きさは変えず、中身を 0 にした空きに替える（blank）。
 * edit は残す箱を直し、消すべき箱なら 'drop'、直しきれなければ 'fail' を返す。
 * 残す箱が途中で切れているか壊れた所の後ろに続いているか、箱が多すぎるか、読み取った箱が 1 つに決まらず（sole）、消しきれたと言えなければ false
 */
function keepOnly(
  file: BoxFile,
  { kept, blank }: { kept: Kept; blank: (box: Box) => void },
  edit: (box: Box) => 'keep' | 'drop' | 'fail',
): boolean {
  const { bytes } = file;
  const visit = (parent: Box): boolean => {
    const names = kept[parent.type] ?? [];
    let end = parent.payload;
    for (const box of boxesIn(file, parent.payload, parent.end)) {
      end = box.end;
      const verdict = names.includes(box.type) ? edit(box) : 'drop';
      if (verdict === 'fail') return false;
      if (verdict === 'drop') blank(box);
      else if (box.type in kept && !visit(box)) return false;
    }
    if (end < parent.end) {
      // 残す箱があれば、途中で切れているか壊れている。なければ、終わりの印か、後ろに付いた余計なもの
      if (mayHold(file, end, parent.end, names)) return false;
      bytes.fill(0, end, parent.end);
    }
    return true;
  };
  return visit(whole(bytes)) && file.left >= 0 && !file.ambiguous;
}

/* ---------- MP4・MOV ---------- */

/** 大きさ（4 バイト。1 なら種類のあとの 8 バイト、0 なら終わりまで）と種類（4 文字）で始まる */
const readBox: ReadBox = ({ bytes }, at, to) => {
  const short = uint(bytes, at, 4);
  const header = short === 1 ? 16 : 8;
  const size = short === 1 ? uint(bytes, at + 8, 8) : short === 0 ? to - at : short;
  const end = size >= header && at + size <= to ? at + size : Number.NaN;
  return { type: text(bytes, at + 4, at + 8), start: at, payload: at + header, end };
};

/** 先頭に来る箱。ftyp のない古い MOV は、ほかのもので始まる */
const FIRST_BOXES = ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'];

const MP4_KEPT: Kept = {
  '': ['ftyp', 'styp', 'moov', 'mdat', 'moof', 'sidx', 'mfra'],
  moov: ['mvhd', 'trak', 'mvex'],
  trak: ['tkhd', 'edts', 'mdia', 'tapt'],
  mdia: ['mdhd', 'hdlr', 'minf', 'elng'],
  minf: ['vmhd', 'smhd', 'gmhd', 'hdlr', 'dinf', 'stbl'],
  stbl: [
    ...['stsd', 'stts', 'ctts', 'cslg', 'stsc', 'stsz', 'stz2', 'stco', 'co64', 'stss', 'stps'],
    ...['sdtp', 'sbgp', 'sgpd', 'subs'],
  ],
  moof: ['mfhd', 'traf'],
  traf: ['tfhd', 'tfdt', 'trun', 'sbgp', 'sgpd', 'subs'],
};

/** トラックの種類（vide は映像、soun は音声）。hdlr の 8 バイト目から */
function handlerOf(file: BoxFile, trak: Box): string | null {
  const hdlr = sole(file, trak, ['mdia', 'hdlr']);
  return hdlr && text(file.bytes, hdlr.payload + 8, hdlr.payload + 12);
}

function videoTrack(file: BoxFile): Box | null {
  const moov = descend(file, whole(file.bytes), ['moov']);
  if (moov === null) return null;
  for (const trak of children(file, moov, 'trak')) {
    if (handlerOf(file, trak) === 'vide') return trak;
  }
  return null;
}

/** tkhd の終わりの、置き方の行列（9 個）と縦横（どれも 4 バイトの固定小数点）。横倒しに回して出すものは入れ替える */
function mp4Size(bytes: Uint8Array): ImageSize | null {
  const file = mp4File(bytes);
  const trak = videoTrack(file);
  const tkhd = trak && descend(file, trak, ['tkhd']);
  if (!tkhd) return null;
  const [width, height] = [uint(bytes, tkhd.end - 8, 2), uint(bytes, tkhd.end - 4, 2)];
  const sideways = uint(bytes, tkhd.end - 44, 4) === 0 && uint(bytes, tkhd.end - 40, 4) !== 0;
  return sideways ? { width: height, height: width } : { width, height };
}

/**
 * 消すトラックの中身（位置情報を時刻ごとに記録したものなど）を mdat から消す。中身の場所は、かたまり（チャンク）ごとの位置（stco・co64）と、
 * かたまりに入る数（stsc）と、1 つずつの大きさ（stsz）で決まる。消した量を返す。
 * 表が読めないか、消す量が limit を超える（同じ場所を何度も指す）なら null
 */
function eraseSamples(file: BoxFile, trak: Box, limit: number): number | null {
  const { bytes: out } = file;
  const table = (type: string) => sole(file, trak, ['mdia', 'minf', 'stbl', type]);
  const [stsc, stsz, stco, co64] = [table('stsc'), table('stsz'), table('stco'), table('co64')];
  const offsets = stco ?? co64;
  // かたまりがなければ、消すものはない
  const chunks = offsets === null ? 0 : uint(out, offsets.payload + 4, 4);
  if (offsets === null || chunks === 0) return 0;
  if (stsc === null || stsz === null) return null;
  const width = offsets === stco ? 4 : 8;
  const runs = uint(out, stsc.payload + 4, 4);
  const same = uint(out, stsz.payload + 4, 4);
  const samples = uint(out, stsz.payload + 8, 4);
  if (!(offsets.payload + 8 + chunks * width <= offsets.end)) return null;
  if (!(runs >= 1 && stsc.payload + 8 + runs * 12 <= stsc.end)) return null;
  if (!(same > 0 || stsz.payload + 12 + samples * 4 <= stsz.end)) return null;
  let run = 0;
  let sample = 0;
  let erased = 0;
  for (let chunk = 0; chunk < chunks && sample < samples; chunk++) {
    const next = stsc.payload + 8 + (run + 1) * 12;
    if (run + 1 < runs && uint(out, next, 4) === chunk + 1) run++;
    const count = Math.min(uint(out, stsc.payload + 8 + run * 12 + 4, 4), samples - sample);
    let size = same * count;
    if (same === 0) {
      for (let i = 0; i < count; i++) size += uint(out, stsz.payload + 12 + (sample + i) * 4, 4);
    }
    sample += count;
    erased += size;
    if (erased > limit) return null;
    const at = uint(out, offsets.payload + 8 + chunk * width, width);
    out.fill(0, at, at + size);
  }
  return erased;
}

function stripMp4(source: Uint8Array): Uint8Array | null {
  const out = source.slice();
  const file = mp4File(out);
  // 消す量は、トラックを合わせてファイル 1 個分まで。同じ場所を指すトラックを大量に並べても、消し続けない
  let left = out.length;
  // 分けて記録した動画（moof のあるもの）は、トラックの中身の場所を読んでいない
  const fragmented = descend(file, whole(out), ['moof']) !== null;
  const blank = ({ start, payload, end }: Box) => {
    for (let i = 0; i < 4; i++) out[start + 4 + i] = 'free'.charCodeAt(i);
    out.fill(0, payload, end);
  };
  const done = keepOnly(file, { kept: MP4_KEPT, blank }, (box) => {
    if (box.type === 'trak') {
      const handler = handlerOf(file, box);
      if (handler === 'vide' || handler === 'soun') return 'keep';
      const erased = fragmented ? null : eraseSamples(file, box, left);
      if (erased === null) return 'fail';
      left -= erased;
      return 'drop';
    }
    if (['mvhd', 'tkhd', 'mdhd'].includes(box.type)) {
      // 版（1 なら日時が 8 バイトずつ）と旗の 4 バイトのあとに、作った日時と変えた日時が並ぶ
      const times = out[box.payload] === 1 ? 16 : 8;
      out.fill(0, box.payload + 4, Math.min(box.payload + 4 + times, box.end));
    }
    // 種類などの 24 バイトのあとの名前。撮った機器の名前が入ることがある
    if (box.type === 'hdlr') out.fill(0, Math.min(box.payload + 24, box.end), box.end);
    return 'keep';
  });
  return done ? out : null;
}

/* ---------- WebM ---------- */

const EBML = '1a45dfa3';
const SEGMENT = '18538067';
const INFO = '1549a966';
const TRACKS = '1654ae6b';
const CLUSTER = '1f43b675';
const SEEK_HEAD = '114d9b74';
const CUES = '1c53bb6b';
const CHAPTERS = '1043a770';
const TAGS = '1254c367';
const ATTACHMENTS = '1941a469';

const TRACK = 'ae';
const SIMPLE_BLOCK = 'a3';
const BLOCK_GROUP = 'a0';
const BLOCK = 'a1';

const SEGMENT_KEPT = [SEEK_HEAD, INFO, TRACKS, CLUSTER, CUES];

/** クラスターと同じか、その上の段の要素 */
const UPPER = [...SEGMENT_KEPT, CHAPTERS, TAGS, ATTACHMENTS, SEGMENT, EBML];

const WEBM_KEPT: Kept = {
  '': [EBML, SEGMENT],
  // 大きさを決めずに書いた動画をつなぐと、2 つ目は 1 つ目の中に続いて見える。消さずに断る（stripWebm）
  [SEGMENT]: [...SEGMENT_KEPT, EBML, SEGMENT],
  // 時刻の単位・長さと、必ず書く決まりの、書き出したプログラムの名前
  [INFO]: ['2ad7b1', '4489', '4d80', '5741'],
  [TRACKS]: [TRACK],
  // 番号・ID・種類・使い方の旗・言語・形式（コーデック）・時間の決まり・映像と音声の設定。トラックの名前は除く
  [TRACK]: [
    ...['d7', '73c5', '83', 'b9', '88', '55aa', '9c', '6de7', '6df8', '55ee', '6d80'],
    ...['22b59c', '22b59d', '86', '63a2', 'aa', '23e383', '234e7a', '23314f', '56aa', '56bb'],
    ...['e0', 'e1'],
  ],
  // 時刻・位置・前のクラスターの大きさと、映像と音声のかたまり
  [CLUSTER]: ['e7', 'a7', 'ab', SIMPLE_BLOCK, BLOCK_GROUP],
  // かたまりと、その長さ・元になるかたまり・余白・透過の映像
  [BLOCK_GROUP]: [BLOCK, '9b', 'fb', '75a2', '75a1'],
};

/** 先頭のバイトの上から何ビット目が最初に 1 かで、長さ（1〜8 バイト）が決まる。0 なら 9 */
const lengthOf = (first: number | undefined) => Math.clz32(first ?? 0) - 23;

/** 先頭のバイトが長さを表す整数。長さの印のビットを先に除く。8 バイトのまま読むと、整数として正しく表せる大きさを超える */
function vint(bytes: Uint8Array, at: number) {
  const length = lengthOf(bytes[at]);
  if (length > 8) return { length, value: Number.NaN, allOnes: false };
  const limit = 2 ** (8 - length);
  const high = (bytes[at] ?? 0) % limit;
  const value = high * 0x100 ** (length - 1) + uint(bytes, at + 1, length - 1);
  const allOnes =
    high === limit - 1 && bytes.subarray(at + 1, at + length).every((byte) => byte === 0xff);
  return { length, value, allOnes };
}

/** 要素の頭。ID と中身の大きさが並ぶ。大きさのすべてのビットが 1 なら、大きさを決めずに書いたもの（'open'）。頭の形でなければ NaN */
function readHead(bytes: Uint8Array, at: number) {
  const idLength = lengthOf(bytes[at]);
  const { length, value, allOnes } = vint(bytes, at + idLength);
  const type = uint(bytes, at, idLength).toString(16);
  const size = idLength > 4 ? Number.NaN : allOnes ? ('open' as const) : value;
  return { type, payload: at + idLength + length, size };
}

const readElement: ReadBox = (file, at, to) => {
  const { type, payload, size } = readHead(file.bytes, at);
  const end = size === 'open' ? openEnd(file, type, payload, to) : payload + size;
  return { type, start: at, payload, end: end <= to ? end : Number.NaN };
};

/** 大きさを決めずに書いたもの（録画しながら書いたもの）の終わり。クラスターは、並びの上の段の要素が次に来るところまで */
function openEnd(file: BoxFile, type: string, payload: number, to: number): number {
  if (type !== CLUSTER) return type === SEGMENT ? to : Number.NaN;
  let at = payload;
  while (at < to) {
    if (--file.left < 0) return Number.NaN;
    // 頭だけを読む。次のクラスターの終わりまでたどると、並んだクラスターの数だけ残りを読み直すことになる
    const child = readHead(file.bytes, at);
    if (UPPER.includes(child.type)) break;
    if (child.size === 'open' || !(child.payload + child.size <= to)) return Number.NaN;
    at = child.payload + child.size;
  }
  return at;
}

function isWebm(bytes: Uint8Array): boolean {
  const docType = descend(webmFile(bytes), whole(bytes), [EBML, '4282']);
  if (docType === null || docType.end - docType.payload > 16) return false;
  return /^webm\0*$/.test(text(bytes, docType.payload, docType.end));
}

/** parent の中の、整数の要素の値。なければ null */
function numberIn(file: BoxFile, parent: Box, type: string): number | null {
  const box = sole(file, parent, [type]);
  return box && uint(file.bytes, box.payload, box.end - box.payload);
}

/** 最初の映像のトラックの縦横。見せるときの縦横（単位がピクセルのもの）が書いてあれば、そちらを使う */
function webmSize(bytes: Uint8Array): ImageSize | null {
  const file = webmFile(bytes);
  const tracks = descend(file, whole(bytes), [SEGMENT, TRACKS]);
  if (tracks === null) return null;
  for (const track of children(file, tracks, TRACK)) {
    const video = descend(file, track, ['e0']);
    if (video === null) continue;
    const value = (type: string) => numberIn(file, video, type);
    const inPixels = (value('54b2') ?? 0) === 0;
    return {
      width: (inPixels ? value('54b0') : null) ?? value('b0') ?? 0,
      height: (inPixels ? value('54ba') : null) ?? value('ba') ?? 0,
    };
  }
  return null;
}

function stripWebm(source: Uint8Array): Uint8Array | null {
  const out = source.slice();
  const file = webmFile(out);
  const blank = ({ start, end }: Box) => {
    const length = end - start;
    out.fill(0, start, end);
    // 空き（Void）の ID。大きさは、入れば 1 バイトで、入らなければ 8 バイトで書く
    out[start] = 0xec;
    if (length <= 128) out[start + 1] = 0x80 + length - 2;
    else {
      out[start + 1] = 0x01;
      new DataView(out.buffer, out.byteOffset).setUint32(start + 5, length - 9);
    }
  };
  // 映像（1）と音声（2）のトラックの番号。ほかのトラック（字幕など）は、クラスターの中のかたまりごと消す
  const kept = new Set<number | null>();
  const tracks = descend(file, whole(out), [SEGMENT, TRACKS]);
  const isKept = (track: Box) => [1, 2].includes(numberIn(file, track, '83') ?? 0);
  const numbers = new Set<number | null>();
  for (const track of tracks ? children(file, tracks, TRACK) : []) {
    const number = numberIn(file, track, 'd7');
    // 番号が重なると、かたまりがどちらのトラックのものか見分けられない
    if (numbers.has(number)) return null;
    numbers.add(number);
    if (isKept(track)) kept.add(number);
  }
  const seen = new Set<string>();
  const done = keepOnly(file, { kept: WEBM_KEPT, blank }, (box) => {
    if ([EBML, SEGMENT, TRACKS].includes(box.type)) {
      // つないだ動画は 2 つ目からトラックの番号の意味が変わり、残すものを取り違える
      if (seen.has(box.type)) return 'fail';
      seen.add(box.type);
    }
    if (box.type === TRACK) return isKept(box) ? 'keep' : 'drop';
    if (![SIMPLE_BLOCK, BLOCK_GROUP, BLOCK].includes(box.type)) return 'keep';
    // かたまりは、トラックの番号で始まる
    const block = box.type === BLOCK_GROUP ? descend(file, box, [BLOCK]) : box;
    return block !== null && kept.has(vint(out, block.payload).value) ? 'keep' : 'drop';
  });
  return done ? out : null;
}

/* ---------- 種類ごとの入口 ---------- */

/** 中身から、受け付ける動画の種類を見分ける。同じ形でも、映像のないもの（音声だけ、HEIC などの画像）は動画にしない。どれでもなければ null */
export function detectVideoType(bytes: Uint8Array): VideoContentType | null {
  if (isWebm(bytes)) return webmSize(bytes) === null ? null : 'video/webm';
  const file = mp4File(bytes);
  const first = readBox(file, 0, bytes.length);
  if (!FIRST_BOXES.includes(first.type) || videoTrack(file) === null) return null;
  const quicktime =
    first.type !== 'ftyp' || text(bytes, first.payload, first.payload + 4) === 'qt  ';
  return quicktime ? 'video/quicktime' : 'video/mp4';
}

/** 動画を画面に出すときの縦横（ピクセル）。読めなければ null */
export function videoSize(bytes: Uint8Array, contentType: VideoContentType): ImageSize | null {
  return validSize(contentType === 'video/webm' ? webmSize(bytes) : mp4Size(bytes));
}

/**
 * 動画から、いつ・どこで・何で撮ったかを示しうる情報を除く。描き直さず、大きさも変えない。
 * 途中で切れているか壊れていて最後までたどれなければ、除ききれたと言えないので null
 */
export function stripVideoMetadata(
  bytes: Uint8Array,
  contentType: VideoContentType,
): Uint8Array | null {
  return contentType === 'video/webm' ? stripWebm(bytes) : stripMp4(bytes);
}
