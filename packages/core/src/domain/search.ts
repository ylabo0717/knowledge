/**
 * 全文検索の結果に添えるもの。
 * このパッケージは外部の製品（DB、検索、ストレージ、認証など）を一切 import しない。
 */

import { escapeRegExp, identifierBoundaries } from './identifier.js';
import { type BodyRange, type Markup, markupOf, type PlainText, plainRange } from './markup.js';
import type { NoteHeading } from './note.js';
import { type TagKey, tagKey } from './tag.js';

/**
 * 語を探すところ。any は語ごとに題か本文、title は題だけ、withAttachments は語ごとに題か本文か添付ファイルの名前・文字
 * （アップロードした人が自分で書き入れた、公開中の版の本文にある添付ファイル）
 */
export type SearchTarget = 'any' | 'title' | 'withAttachments';

/** 検索で探す、添付ファイルの名前と取り出した文字 */
export interface SearchAttachment {
  attachmentId: string;
  /** アップロードしたときの元のファイル名 */
  filename: string;
  /** 添付ファイルから取り出した文字 */
  text: string;
}

/**
 * 検索で比べる文字の形（NFC）。濁点・半濁点やアクセントを分けて書いた文字（NFD。macOS のファイル名や PDF から取り出した文字に多い）を
 * 1 文字で書いた文字にそろえ、見た目が同じ語を同じに探す。全角と半角は別の文字のまま探す。探す言葉は、契約が受け取るときに同じ形にする
 */
export const composed = (text: string): string => text.normalize('NFC');

/** ノートの版の題と本文を、検索で比べる形（composed）にする。見出しの位置も、そろえた本文での位置に直す */
export function composedNote<
  T extends { title: string; body: string; headings: readonly NoteHeading[] },
>(published: T): T & { headings: NoteHeading[] } {
  const { title, body, headings } = published;
  let from = 0;
  let offset = 0;
  return {
    ...published,
    title: composed(title),
    body: composed(body),
    // 見出しは原文の順で、行の頭から始まる（前の文字と 1 文字にまとまらない）ので、見出しの間ごとにそろえた長さを足していける
    headings: headings.map((heading) => {
      offset += composed(body.slice(from, heading.offset)).length;
      from = heading.offset;
      return { ...heading, offset };
    }),
  };
}

/** 抜粋の長さ（UTF-16 の文字数）。切ったところに付ける「…」は数えない */
export const EXCERPT_LENGTH = 100;

/** 抜粋で、一致したところより前に見せる長さ */
const CONTEXT_BEFORE = 30;
/** 識別子をつくる文字（identifier.ts の識別子の並びと同じ） */
const IDENTIFIER_CHAR = /[A-Za-z0-9_.#-]/;
/** 抜粋の端で識別子を切らないために、切り落としてよい文字の数。長い URL などはこれより長ければそのまま切る */
const IDENTIFIER_CUT_MAX = 30;

/**
 * 小文字にそろえた文字が語を含むかを確かめる関数（全文検索の索引と同じ照合）。wholeIdentifiers なら、語の頭と終わりの識別子は
 * 識別子全体で照合する（ERR_42 は ERR_420 に一致しない。identifier.ts）。そうでなければ、そのまま含むか（部分一致）
 */
export function termMatcher(term: string, wholeIdentifiers: boolean): (lowered: string) => boolean {
  const lowered = term.toLowerCase();
  const { before, after } = wholeIdentifiers
    ? identifierBoundaries(lowered)
    : { before: '', after: '' };
  if (before === '' && after === '') return (text) => text.includes(lowered);
  const pattern = new RegExp(`${before}${escapeRegExp(lowered)}${after}`, 'u');
  return (text) => pattern.test(text);
}

/**
 * 語を文字の中で探す正規表現（RegExp に giu を付けて使う）。語をそのままの文字として探し、語の中の空白の並びはどの長さの空白・改行にも一致させる。
 * wholeIdentifiers なら、語の頭と終わりの識別子は識別子全体で照合する（ERR_42 は ERR_420 に一致しない。identifier.ts）。
 * 本文の一致したところを探すのと、画面が題と抜粋の一致したところに印を付けるの（検索の応答の highlights）に使い、両方を同じ決まりにする
 */
export function termPattern(term: string, wholeIdentifiers: boolean): string {
  const words = term
    .trim()
    .split(/\s+/)
    .filter((word) => word !== '');
  const { before, after } = wholeIdentifiers
    ? identifierBoundaries(term.trim())
    : { before: '', after: '' };
  return `${before}${words.map(escapeRegExp).join('\\s+')}${after}`;
}

/** termMatcher で探す文字列。元のファイル名は URL にも使うので、照合するときだけ NFC にそろえる */
export const attachmentSearchFields = ({ filename, text }: SearchAttachment): string[] => [
  composed(filename).toLowerCase(),
  text.toLowerCase(),
];

/** 添付ファイルの中で語を探す関数。同じファイルで同じ語を 2 度探さない（attachmentFinder） */
export interface AttachmentFinder {
  /** 名前か文字が語を含むか（termMatcher と同じ照合） */
  has(attachment: SearchAttachment, term: string): boolean;
  /** 文字での最初の一致の位置。なければ null */
  indexOf(attachment: SearchAttachment, term: string): number | null;
  /** 名前に一致するか。抜粋と同じく、語の中の空白の並びはどの長さの空白にも一致させる */
  inName(attachment: SearchAttachment, term: string): boolean;
}

/**
 * 1 回の検索で使い回す AttachmentFinder を作る。同じファイルをいくつものノートに貼れるので、ノートごとに探し直すと、
 * 手間がファイルの長さとノートの数の掛け算で増える。ファイルは attachmentId で見分ける
 */
export function attachmentFinder(wholeIdentifiers: boolean): AttachmentFinder {
  const pattern = (term: string) => new RegExp(termPattern(term, wholeIdentifiers), 'iu');
  const fields = memoized(attachmentSearchFields);
  return {
    has: memoized((attachment, term) =>
      fields(attachment, '').some(termMatcher(term, wholeIdentifiers)),
    ),
    indexOf: memoized(({ text }, term) => pattern(term).exec(text)?.index ?? null),
    inName: ({ filename }, term) => pattern(term).test(composed(filename)),
  };
}

/** ファイルと語の組ごとに、結果を 1 度だけ計算する */
function memoized<T>(
  compute: (attachment: SearchAttachment, term: string) => T,
): (attachment: SearchAttachment, term: string) => T {
  const results = new Map<string, Map<string, T>>();
  return (attachment, term) => {
    const known = results.get(attachment.attachmentId) ?? new Map<string, T>();
    results.set(attachment.attachmentId, known);
    const before = known.get(term);
    if (before !== undefined) return before;
    const result = compute(attachment, term);
    known.set(term, result);
    return result;
  };
}

/**
 * 公開中の版の題・本文・タグが検索の条件に一致するか。索引と同じく、どの語も題か本文にそのまま含むか（語ごとに題と本文のどちらでも
 * よい。target が title なら題だけ、withAttachments なら attachments の名前・文字でもよい。英字の大文字と小文字、濁点を分けて書いたか（composed）は
 * 区別しない。wholeIdentifiers なら語の頭と終わりの識別子は識別子全体で照合する）と、tag で絞るならそのタグが付いているかを見る
 */
export function matchesSearch(
  published: {
    title: string;
    body: string;
    tags: string[];
    attachments: readonly SearchAttachment[];
  },
  query: {
    terms: readonly string[];
    target: SearchTarget;
    tag?: TagKey;
    wholeIdentifiers?: boolean;
  },
  files = attachmentFinder(query.wholeIdentifiers ?? false),
): boolean {
  const title = composed(published.title).toLowerCase();
  const body = composed(published.body).toLowerCase();
  const attachments = query.target === 'withAttachments' ? published.attachments : [];
  return (
    query.terms.every((term) => {
      const has = termMatcher(term, query.wholeIdentifiers ?? false);
      return (
        has(title) ||
        (query.target !== 'title' && has(body)) ||
        attachments.some((file) => files.has(file, term))
      );
    }) &&
    (query.tag === undefined || published.tags.some((name) => tagKey(name) === query.tag))
  );
}

/**
 * 探した語がどこでそろったか（検索の結果のカードの印）。強いものから順に決める。
 * title: どの語も題にある（本文にもあってよい）。section: 題にない語があり、どの語も本文の読む画面に出る 1 つの節にある。
 * titleAndSection: 題にない語は画面に出る 1 つの節にそろい、その節にない語は題にある。sections: 題にない語が画面に出る別々の節に散った。
 * source: 題にない語のどれかが、画面に出ないところ（リンクの行き先など）にしかない。attachment: 題にも本文にもない語が、添付ファイルの名前か文字にある。
 * semantic: 語ではなく、意味が近い節で見つけた（語はそろっていない）
 */
export type Coverage =
  'title' | 'section' | 'titleAndSection' | 'sections' | 'source' | 'attachment' | 'semantic';

/**
 * 検索の結果に添える根拠。抜粋と節の見出しは、本文で一致したところから作る。
 * matchedIn は、探した語が、公開中の版のどこで一致したか（題にある語は本文になくてもよい）。semantic: 語ではなく意味の近さで見つけた（意味検索だけで見つけた）。
 * body: 題にない語がどれも、本文の読む画面に文字として出るところの 1 つの節にそろった。sections: 題にない語が、画面に出るところの別々の節に散った。
 * source: 題にない語のどれかが、本文の原文にだけあって画面に出ないところ（リンクの行き先など）にしかない（どの語も題にあれば、
 * 本文では画面に出ないところにだけある）。title: どの語も本文にない（題だけに一致した）。attachment: 題にも本文にもない語が、添付ファイルの名前か文字にある
 */
export type SearchEvidence =
  | {
      matchedIn: 'body' | 'source' | 'title';
      coverage: Exclude<Coverage, 'sections' | 'attachment' | 'semantic'>;
      /** 一致したところのまわりの抜粋。本文に一致しなければ本文の書き出し */
      excerpt: string;
      /** body のとき、語がそろった節の見出し。最初の見出しより前でそろった、見出しがない、body でなければ null */
      heading: NoteHeading | null;
    }
  | {
      matchedIn: 'sections';
      coverage: 'sections';
      /** 語ごとの最初の一致を節ごとにまとめた、一致した行の中の抜粋（本文の順で 2 つ以上） */
      excerpts: string[];
    }
  | {
      matchedIn: 'attachment';
      coverage: 'attachment';
      /** 題にも本文にもない語を含む添付ファイル（渡した順で 1 つ以上）と、その添付ファイルでの最初の一致のまわりの抜粋（名前だけの一致なら空文字列） */
      attachments: AttachmentEvidence[];
    }
  | SemanticEvidence;

/** 意味検索だけで見つけた結果の根拠。語の一致ではないので、一致したところは作らず、意味が近い節から作る */
export interface SemanticEvidence {
  matchedIn: 'semantic';
  coverage: 'semantic';
  /** 意味が近い節の本文の書き出し（節の範囲の中だけ） */
  excerpt: string;
  /** その節の見出し。最初の見出しより前の書き出しの節なら null */
  heading: NoteHeading | null;
}

/** 意味検索だけで見つけ、意味が近い節が添付ファイルにある結果の根拠 */
export interface SemanticAttachmentEvidence {
  matchedIn: 'semantic';
  coverage: 'semantic';
  /** そのファイルと、節の書き出し */
  attachments: [AttachmentEvidence];
}

/** 根拠にした添付ファイルと、その文字の抜粋 */
export interface AttachmentEvidence {
  attachmentId: string;
  filename: string;
  excerpt: string;
}

/**
 * 1 つの語の、本文での一致。節は本文を見出しで区切ったもので、0 は最初の見出しより前、i（1 以上）は i 番目の見出しから次の見出しの前まで
 */
interface TermMatches {
  /** 題にこの語があるか */
  inTitle: boolean;
  /** 節ごとの、画面に出る文字での最初の一致（節の順） */
  visible: Map<number, BodyRange>;
  /** 画面に出ない文字での最初の一致の位置。なければ null */
  hidden: number | null;
}

/**
 * 検索の結果の根拠。公開中の版の本文（Markdown の原文）で語が一致したところを決め、そこから抜粋と
 * 節の見出しを作るので、抜粋に出る一致と「該当箇所へ」の行き先の節はいつも同じところになる。
 * 題にない語がどれも 1 つの節の画面に出る文字にあれば、その節（すべての語がそろう節を先に選ぶ）で最初の一致から作る。
 * 別々の節に散れば 1 つの節には決めず、節ごとに一致した行の抜粋を並べる。題にない語のどれかが画面に出ない文字（リンクの行き先など）にしか
 * なければ、その一致から、原文のままの抜粋を作り（記号を外すと一致したところも消えるため）、節を添えない。どの語も本文になければ本文の書き出し。
 * 語が 1 つなら、画面に出る文字での最初の一致（なければ画面に出ない文字での最初の一致）から作ることになる。
 * 語がそろったところ（coverage）は、どの語も題にあれば抜粋をどこから作っても title にし、節で決めたなら、その節にどの語もあるかで分ける。
 * 題にも本文にもない語があれば、attachments（本文に出てくる順の添付ファイル）の名前か文字で根拠を作る（attachmentEvidence）。
 * wholeIdentifiers なら、語の頭と終わりの識別子は識別子全体で一致したところだけを使う（索引と同じ照合。identifier.ts）。
 * 濁点を分けて書いた文字は、索引と同じく 1 文字にそろえて（composedNote）探し、抜粋もそろえた文字で作る
 */
export function searchEvidence(
  published: { title: string; body: string; headings: readonly NoteHeading[] },
  terms: readonly string[],
  attachments: readonly SearchAttachment[] = [],
  {
    wholeIdentifiers = false,
    files = attachmentFinder(wholeIdentifiers),
  }: { wholeIdentifiers?: boolean; files?: AttachmentFinder } = {},
): SearchEvidence {
  const { title: composedTitle, body, headings } = composedNote(published);
  const title = composedTitle.toLowerCase();
  const starts = [0, ...headings.map((heading) => heading.offset)];
  let markup: Markup | undefined;
  const markupOfBody = () => {
    markup ??= markupOf(body);
    return markup;
  };
  const matches: TermMatches[] = terms.map((term) => ({
    inTitle: termMatcher(term, wholeIdentifiers)(title),
    ...findMatches(body, term, starts, () => markupOfBody().hidden, wholeIdentifiers),
  }));
  const inBody = matches.filter((m) => m.visible.size > 0 || m.hidden !== null);
  // 題にも本文にもない語は、添付ファイルの名前か文字にしかない
  const outside = terms.filter((_, i) => {
    const m = matches[i];
    return m !== undefined && !m.inTitle && m.visible.size === 0 && m.hidden === null;
  });
  const fromAttachments =
    outside.length === 0 ? null : attachmentEvidence(attachments, outside, files);
  if (fromAttachments !== null) return fromAttachments;
  const required = inBody.filter((m) => !m.inTitle);
  const allInTitle = matches.every((m) => m.inTitle);
  const sourceAt = (from: TermMatches[]) => {
    const at = from.flatMap((m) => m.hidden ?? []);
    return at.length === 0 ? null : Math.min(...at);
  };
  const hiddenOnly = sourceAt(required.filter((m) => m.visible.size === 0));
  if (hiddenOnly !== null) {
    return {
      matchedIn: 'source',
      coverage: 'source',
      excerpt: cutAround(body, hiddenOnly),
      heading: null,
    };
  }
  const sections = starts.map((_, section) => section);
  const covers = (section: number, from: TermMatches[]) =>
    from.every((m) => m.visible.has(section));
  const section =
    sections.find((s) => covers(s, matches)) ??
    sections.find((s) => covers(s, required) && matches.some((m) => m.visible.has(s)));
  if (section !== undefined) {
    const found = matches.flatMap((m) => m.visible.get(section) ?? []);
    return {
      matchedIn: 'body',
      coverage: allInTitle ? 'title' : covers(section, matches) ? 'section' : 'titleAndSection',
      excerpt: excerptAt(body, found, markupOfBody()),
      heading: headings[section - 1] ?? null,
    };
  }
  if (required.length > 0) {
    // 題にない語は、どれも画面に出る文字で一致したが 1 つの節にそろわない。語ごとの最初の一致を節ごとにまとめる
    const firsts = new Map<number, BodyRange[]>();
    for (const m of required) {
      const [first] = m.visible;
      if (first === undefined) continue;
      const [s, found] = first;
      firsts.set(s, [...(firsts.get(s) ?? []), found]);
    }
    return {
      matchedIn: 'sections',
      coverage: 'sections',
      excerpts: [...firsts]
        .toSorted(([a], [b]) => a - b)
        .map(([, found]) => lineExcerptAt(body, found, markupOfBody())),
    };
  }
  // どの語も題にあり、本文の画面に出る文字には一致しない
  const source = sourceAt(inBody);
  return source === null
    ? {
        matchedIn: 'title',
        coverage: 'title',
        excerpt: excerptAt(body, [], markupOfBody()),
        heading: null,
      }
    : { matchedIn: 'source', coverage: 'title', excerpt: cutAround(body, source), heading: null };
}

/**
 * 一致した全ファイルを本文順で返す。該当がなければ null。
 * 中身にも一致したらその箇所を示す。名前だけのときは無関係な文章を根拠にしないよう抜粋を空にする
 */
function attachmentEvidence(
  attachments: readonly SearchAttachment[],
  terms: readonly string[],
  finder: AttachmentFinder,
): SearchEvidence | null {
  const files: AttachmentEvidence[] = [];
  for (const attachment of attachments) {
    const { attachmentId, filename } = attachment;
    const at = Math.min(...terms.map((term) => finder.indexOf(attachment, term) ?? Infinity));
    if (at !== Infinity) {
      files.push({ attachmentId, filename, excerpt: cutAround(attachment.text, at) });
    } else if (terms.some((term) => finder.inName(attachment, term))) {
      files.push({ attachmentId, filename, excerpt: '' });
    }
  }
  return files.length === 0
    ? null
    : { matchedIn: 'attachment', coverage: 'attachment', attachments: files };
}

/**
 * 意味検索だけで見つけた結果の根拠。意味が近い節（chunk。同じ版の原文の範囲と見出しのアンカー）の
 * 本文の書き出しから、節の範囲の中だけで抜粋を作り、その節の見出しを添える。語の一致ではないので、一致したところは作らない
 */
export function semanticEvidence(
  published: { body: string; headings: readonly NoteHeading[] },
  chunk: { anchor: string | null; start: number; end: number },
): SemanticEvidence {
  const { body } = published;
  const opening = plainRange(body, chunk, chunk.start, [], markupOf(body));
  return {
    matchedIn: 'semantic',
    coverage: 'semantic',
    excerpt: cutAround(opening.text, 0),
    heading:
      chunk.anchor === null
        ? null
        : (published.headings.find((heading) => heading.anchor === chunk.anchor) ?? null),
  };
}

/** 意味検索だけで、添付ファイルの節（text はその節の文字）で見つけた結果の根拠。節の書き出しから、見出しの記号を除いて抜粋を作る */
export const semanticAttachmentEvidence = ({
  attachmentId,
  filename,
  text,
}: SearchAttachment): SemanticAttachmentEvidence => ({
  matchedIn: 'semantic',
  coverage: 'semantic',
  attachments: [
    { attachmentId, filename, excerpt: cutAround(text.replace(/^#{1,6}[ \t]+/, ''), 0) },
  ],
});

/**
 * 本文で term に一致したところ。英字の大文字と小文字を区別せず、空白と改行の並びを 1 つの空白とみなして探す。
 * wholeIdentifiers なら、語の頭と終わりの識別子は識別子全体で一致したところだけにする。
 * starts は節の始まりの位置（starts[i] が節 i の始まり）で、節ごとに画面に出る文字での最初の一致と、画面に出ない文字での最初の一致を返す
 */
function findMatches(
  body: string,
  term: string,
  starts: readonly number[],
  hiddenOf: () => BodyRange[],
  wholeIdentifiers: boolean,
): Omit<TermMatches, 'inTitle'> {
  const visible = new Map<number, BodyRange>();
  let hiddenAt: number | null = null;
  if (term.trim() === '') return { visible, hidden: hiddenAt };
  const pattern = new RegExp(termPattern(term, wholeIdentifiers), 'giu');
  // 一致は先頭からの順に出てくるので、節も隠れた範囲も先頭から順に見送り、一致ごとに調べ直さない（本文の長さに比例する手間で済む）
  let section = 0;
  let next = 0;
  for (let m = pattern.exec(body); m !== null; m = pattern.exec(body)) {
    const start = m.index;
    const end = start + m[0].length;
    while ((starts[section + 1] ?? Number.POSITIVE_INFINITY) <= start) section++;
    const hidden = hiddenOf();
    let range = hidden[next];
    while (range !== undefined && range.end <= start) range = hidden[++next];
    if (range === undefined || end <= range.start) {
      visible.set(section, { start, end });
      // この節のあとの一致は要らないので、次の節の始まりから探す
      const following = starts[section + 1];
      if (following === undefined) break;
      pattern.lastIndex = following;
    } else {
      hiddenAt ??= start;
    }
  }
  return { visible, hidden: hiddenAt };
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** index がサロゲートペアの途中なら、そのペアの始まり */
const pairStart = (body: string, index: number) =>
  isHighSurrogate(body.charCodeAt(index - 1)) && isLowSurrogate(body.charCodeAt(index))
    ? index - 1
    : index;

/** 空白と改行の並びを 1 つの空白につめる */
const squash = (text: string) => text.replace(/\s+/g, ' ');

/** 空白文字か。空白と改行の並びは、つめると 1 文字と数える */
const isSpace = (char: string | undefined) => char !== undefined && /\s/.test(char);

/**
 * 本文の at から、空白と改行の並びを 1 文字と数えて count 文字ぶん後ろ（step が 1）か前（step が -1）の位置。本文の端で止まり、
 * サロゲートペアの途中では止まらない（切り出したところで、絵文字の組み合わせを読み違えないように）
 */
function walk(body: string, at: number, count: number, step: 1 | -1): number {
  // 進む向きにある次の文字
  const ahead = (index: number) => body[step === 1 ? index : index - 1];
  let i = at;
  for (let counted = 0; counted < count && ahead(i) !== undefined; counted++) {
    const space = isSpace(ahead(i));
    i += step;
    while (space && isSpace(ahead(i))) i += step;
  }
  if (pairStart(body, i) !== i) i += step;
  return i;
}

/** index から地域指示記号（2 つ並べて 1 つの国旗にする文字）が始まるか */
const isRegionalIndicator = (body: string, index: number) => {
  const code = body.codePointAt(index);
  return code !== undefined && code >= 0x1f1e6 && code <= 0x1f1ff;
};

/**
 * index が並んだ地域指示記号の対（国旗）の間なら、その対の始まり。国旗は並びの頭から 2 つずつ組むので、前に続く数で決める
 */
function flagStart(body: string, index: number): number {
  if (!isRegionalIndicator(body, index)) return index;
  let before = 0;
  while (isRegionalIndicator(body, index - 2 * (before + 1))) before++;
  return before % 2 === 1 ? index - 2 : index;
}

/** at を含む行の範囲 */
function lineAround(body: string, at: number): BodyRange {
  const start = at === 0 ? 0 : body.lastIndexOf('\n', at - 1) + 1;
  const end = body.indexOf('\n', at);
  return { start, end: end < 0 ? body.length : end };
}

/** 一致したところ（found）のうち、いちばん前の始まり。なければ本文の先頭 */
const firstOf = (found: readonly BodyRange[]) =>
  found.length === 0 ? 0 : Math.min(...found.map(({ start }) => start));

/**
 * 抜粋を作るために、一致の前と後ろで記号を外す長さの目安の上限。記号ばかりが続く本文で、結果の 1 件ごとに本文全体を読み直さないようにする。
 * 記号がこれより長く続けば、その先の文字は抜粋に入れない。空白のほかの文字が残っていれば、切ったところとして「…」を付ける
 */
const STRIP_REACH_MAX = 50_000;

/** 記号を外す長さ。足りるまで順に広げる */
const STRIP_REACHES = [EXCERPT_LENGTH * 4, EXCERPT_LENGTH * 32, STRIP_REACH_MAX];

/**
 * 本文の、最初の一致を含む行の中だけで作る抜粋（excerptAt と同じ切り出し）。節ごとの抜粋を並べるとき、となりの節の文と重ねないようにする。
 * 表の行と、離れて対になる印（**）を見分けられるよう、はじめから上限までの長さを読む
 */
export const lineExcerptAt = (body: string, found: readonly BodyRange[], markup: Markup): string =>
  excerptAt(body, found, markup, lineAround(body, firstOf(found)), [STRIP_REACH_MAX]);

/** 抜粋の片側に要る、つめた文字の数。切ったと分かるための分も含む（cutAround が読む長さ） */
const EXCERPT_REACH = EXCERPT_LENGTH + 2;

/**
 * 本文（Markdown の原文）の、画面に出る文字で一致したところ（found）のうち、最初の一致のまわりの抜粋。一致がなければ本文の書き出し。記法の記号を外して（plainRange）、読む画面と同じ文字で見せる。
 * 長い本文でも、最初の一致の前後の、記号を外しても切り出しに足りるところだけを外す（STRIP_REACH_MAX まで）。
 * within を渡せば、その範囲の中だけで作る。reaches は、一致の前と後ろで記号を外す長さを、試す順に並べたもの
 */
function excerptAt(
  body: string,
  found: readonly BodyRange[],
  markup: Markup,
  within: BodyRange = { start: 0, end: body.length },
  reaches = STRIP_REACHES,
): string {
  const at = firstOf(found);
  let excerpt = '';
  for (const reach of reaches) {
    // 行の頭から読まないと、行の頭の記号を見分けられない。行がとても長ければ、その途中から読む
    const from = Math.max(0, at - reach);
    const to = Math.min(body.length, at + reach);
    const start = Math.max(
      within.start,
      lineAround(body, from).start,
      flagStart(body, pairStart(body, Math.max(0, from - reach))),
    );
    const end = Math.min(within.end, lineAround(body, to).end, pairStart(body, to + reach));
    const plain = plainRange(body, { start, end }, at, found, markup);
    excerpt = cutAround(plain.text, plain.at, {
      before: /\S/.test(body.slice(within.start, start)),
      after: /\S/.test(body.slice(end, within.end)),
    });
    if (isEnough(plain, start === within.start, end === within.end)) break;
  }
  return excerpt;
}

/** 記号を外した文字が、抜粋を切り出すのに足りるか。作る範囲の端まで読んでいれば足りる */
const isEnough = ({ text, at }: PlainText, fromStart: boolean, toEnd: boolean) =>
  (fromStart || squash(text.slice(0, at)).length > EXCERPT_REACH) &&
  (toEnd || squash(text.slice(at)).length > EXCERPT_REACH);

/**
 * 文字 body の at のまわりの抜粋。空白と改行を 1 つの空白につめ、at の CONTEXT_BEFORE 文字前から EXCERPT_LENGTH 文字を
 * 切り出す（終わりに近ければ、本文の終わりまでで長さいっぱいになるよう前へずらす）。at が 0 なら本文の先頭から切り出す。
 * 切ったところには「…」を付け、書記素（組み合わせた絵文字、結合文字、サロゲートペア）の途中では切らない。
 * 長い本文でも、at の前後の切り出しに要るところだけを読む。ただし読み始めが並んだ国旗の中なら、対の組み方を決めるため、
 * 前に続く地域指示記号を並びの頭まで数える（並びの長さに比例する手間）。
 * body の外に、読まなかった、空白のほかの文字が残っているときは、unread の before か after を true にする（その端も切ったところとする）
 */
function cutAround(
  body: string,
  at: number,
  unread: { before: boolean; after: boolean } = { before: false, after: false },
): string {
  // 両側に長さより 2 文字（本文の端で除く空白の 1 文字と、切ったと分かるための 1 文字）多く読めば、さらに外の文字は切り出しに入らない
  // 読み始めを国旗の途中にすると、そこから対を組み違える
  const from = flagStart(body, walk(body, at, EXCERPT_LENGTH + 2, -1));
  const to = walk(body, at, EXCERPT_LENGTH + 2, 1);
  const head = squash(body.slice(from, at));
  const before = from === 0 ? head.trimStart() : head;
  let flat = before + squash(body.slice(at, to));
  if (from === 0) flat = flat.trimStart();
  if (to === body.length) flat = flat.trimEnd();
  const found = before.length;
  let start =
    found <= 0 ? 0 : Math.max(0, Math.min(found - CONTEXT_BEFORE, flat.length - EXCERPT_LENGTH));
  let end = Math.min(flat.length, start + EXCERPT_LENGTH);
  // 識別子（英数字と _ . # - の並び）の途中では切らない。切ると、切れた識別子（v1.20 の v1.2）が識別子全体の印（termPattern）に当たる。
  // 切り落とすのが IDENTIFIER_CUT_MAX 文字までなら、識別子をまるごと外す。一致したところは頭から CONTEXT_BEFORE 文字、終わりから
  // EXCERPT_LENGTH - CONTEXT_BEFORE 文字以上離れているので、一致を含む識別子を外すには上限より多く切り落とすことになり、一致は外れない
  const runStart = (i: number) => {
    let j = i;
    while (j > 0 && IDENTIFIER_CHAR.test(flat[j - 1] ?? '')) j--;
    return j;
  };
  const runEnd = (i: number) => {
    let j = i;
    while (j < flat.length && IDENTIFIER_CHAR.test(flat[j] ?? '')) j++;
    return j;
  };
  const inRun = (i: number) =>
    i > 0 &&
    i < flat.length &&
    IDENTIFIER_CHAR.test(flat[i - 1] ?? '') &&
    IDENTIFIER_CHAR.test(flat[i] ?? '');
  /** start を書記素の終わりへ進め、end を書記素の頭へ戻す */
  const alignToGraphemes = () => {
    for (const { index, segment } of graphemes.segment(flat)) {
      if (index >= end) break;
      const segmentEnd = index + segment.length;
      if (index < start && start < segmentEnd) start = segmentEnd;
      if (end < segmentEnd) end = index;
    }
  };
  alignToGraphemes();
  if (inRun(start)) {
    const next = runEnd(start);
    if (next - start <= IDENTIFIER_CUT_MAX) start = next;
  }
  if (inRun(end)) {
    const previous = runStart(end);
    if (end - previous <= IDENTIFIER_CUT_MAX) end = previous;
  }
  // 識別子の調整の前と後で書記素の境に合わせる。前に合わせるのは、終わりが識別子の最後の英数字と結合文字の間（v1.20 + U+0301）に
  // 来ても識別子の途中として外すため。後に合わせるのは、識別子の終わりに結合文字が続くと、外したあとの頭が書記素の途中になるため
  alignToGraphemes();
  end = Math.max(start, end);
  const cutBefore = start > 0 || unread.before;
  const cutAfter = end < flat.length || unread.after;
  return `${cutBefore ? '…' : ''}${flat.slice(start, end)}${cutAfter ? '…' : ''}`;
}
