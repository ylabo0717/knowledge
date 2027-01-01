/**
 * ノートのつながり。起点のノートか節から、次に読むノートを、本文に書いた参照（relations）と、
 * 起点の文字から見つけた候補（suggestions）に分けて、理由と根拠を付けて返す
 */

import { errorCodesIn } from './identifier.js';
import { type BodyRange, type Markup, markupOf } from './markup.js';
import {
  type Backlink,
  type LinkContext,
  type LinkedNote,
  type Note,
  type NoteSummary,
  type PublishedNote,
  sectionRange,
} from './note.js';
import type { NoteRelation, RelationKind } from './relation.js';
import { lineExcerptAt } from './search.js';
import { tagKey } from './tag.js';

/** 一度に調べるエラーコードの数の上限。コードごとに索引を引くので、コードの一覧のような本文でも引く回数を抑える */
export const CONNECTION_CODES_MAX = 20;

/**
 * 題の候補にする文字の長さの上限。題の長さの上限（契約の NOTE_TITLE_MAX_LENGTH）と同じで、変えるときは一緒に変える。
 * かぎ括弧を深く入れ子にした本文でも、取り出す文字の量が本文の長さの 2 乗にならないようにする
 */
const QUOTED_TITLE_MAX_LENGTH = 200;

/** ノートの公開中の版のうち、言及と根拠を取り出すところ */
type PublishedText = Pick<Note, 'id' | 'revision' | 'body' | 'headings'>;

/** つながりの根拠。noteId のノートの revision の版の、heading の節（最初の見出しより前なら null）にある文 */
export interface ConnectionEvidence {
  noteId: string;
  revision: number;
  heading: LinkContext['heading'];
  text: string;
}

/**
 * 本文に書かれた参照と、その相手のノート。direction は、起点から相手へのリンク（outgoing）か、相手から起点へのリンク（incoming）か。
 * scope は、求めた節の中に書いたリンクなら section、節を特定できない、ノートどうしの関係なら note。
 * evidence はリンクを書いた側のノートのもので、リンクの位置を保存する前に公開したままなら null
 */
export interface ConnectionRelation extends PublishedNote {
  direction: 'outgoing' | 'incoming';
  scope: 'section' | 'note';
  evidence: ConnectionEvidence | null;
}

/** 公開中の版に付いている関係と、相手のノート。direction は、読む起点から相手へ付けた関係（outgoing）か、相手から起点へ付けた関係（incoming）か */
export interface PublishedRelation extends PublishedNote {
  direction: 'outgoing' | 'incoming';
  relation: NoteRelation;
  /** 付けられた側（incoming の起点）の持ち主が、自分のノートから外したか。outgoing ではいつも false */
  hidden: boolean;
}

/**
 * 書き手が確かめて付けた、種類のある関係と、その相手のノート。direction が outgoing なら起点が関係を付けたノート（NoteRelation の起点）、
 * incoming なら相手が付けたノート。sourceEvidence は付けたノートの、targetEvidence は付けられたノートの根拠で、どちらもいまの公開中の版にある
 */
export interface TypedRelation extends PublishedNote {
  /** 関係の ID。付けられた側の持ち主が、自分のノートから外すときに指す */
  id: string;
  kind: RelationKind;
  direction: 'outgoing' | 'incoming';
  condition: string | null;
  sourceEvidence: ConnectionEvidence;
  targetEvidence: ConnectionEvidence;
}

/**
 * 候補に挙げた理由。evidence は起点で言及しているところ。
 * title_mention: かぎ括弧の中の文字が相手の題と同じ。sameTitle は、同じ題のノートがほかにもあるか。
 * same_identifier: 同じエラーコード（identifier）が相手にもある。targetEvidence は相手の本文でコードが出るところで、題にだけあれば null。
 * sharedTags は、両方のノートに付いているタグ。同じ表記のコードが同じシステムのものかを、本文から推し量って言い切らず、書いた人が付けたタグを
 * 手掛かりとして添える。なければ、同じシステムかは分からない
 */
export type ConnectionReason =
  | { kind: 'title_mention'; sameTitle: boolean; evidence: ConnectionEvidence }
  | {
      kind: 'same_identifier';
      identifier: string;
      evidence: ConnectionEvidence;
      targetEvidence: ConnectionEvidence | null;
      sharedTags: string[];
    };

/** 起点からリンクしていないが、起点の文字から見つけた候補 */
export interface ConnectionSuggestion extends PublishedNote {
  reasons: ConnectionReason[];
}

/** 起点のノートのうち、つながりを調べるところ。heading が null ならノート全体、そうでなければその見出しの節（深い見出しを含む） */
export interface ConnectionFocus {
  heading: LinkContext['heading'];
  range: BodyRange;
}

/** anchor の見出しの節か、anchor がなければノート全体。その見出しがなければ null */
export function connectionFocus(
  source: PublishedText,
  anchor: string | undefined,
): ConnectionFocus | null {
  if (anchor === undefined) return { heading: null, range: { start: 0, end: source.body.length } };
  const range = sectionRange(source, anchor);
  return range && { heading: headingAt(source, range.start), range };
}

/** 本文の at を含む節の見出し（at より前の最後の見出し）。最初の見出しより前なら null */
function headingAt({ headings }: PublishedText, at: number): LinkContext['heading'] {
  const heading = headings.findLast((h) => h.offset <= at);
  return heading === undefined ? null : { text: heading.text, anchor: heading.anchor };
}

/**
 * 本文の at から後ろに最初に出る text（題か識別子）のまわり。題の at は、題の前のかぎ括弧の位置。
 * 1 つの本文から根拠をいくつも取り出すので、記号の読み取り（本文の長さに比例する）は呼ぶ側が 1 度だけ行って渡す
 */
function evidenceAt(
  note: PublishedText,
  markup: Markup,
  at: number,
  text: string,
): ConnectionEvidence {
  const start = note.body.indexOf(text, at);
  return {
    noteId: note.id,
    revision: note.revision,
    heading: headingAt(note, start),
    text: lineExcerptAt(note.body, [{ start, end: start + text.length }], markup),
  };
}

/** リンクを書いた側のノートの、保存してあるリンクのまわり */
const linkEvidence = (
  writer: { id: string; revision: number },
  context: LinkContext | null,
): ConnectionEvidence | null =>
  context && {
    noteId: writer.id,
    revision: writer.revision,
    heading: context.heading,
    text: context.sentence,
  };

/** 範囲の中で始まる見出しのアンカー */
export const anchorsIn = (
  { headings }: Pick<PublishedText, 'headings'>,
  range: BodyRange,
): ReadonlySet<string> =>
  new Set(
    headings.filter((h) => range.start <= h.offset && h.offset < range.end).map((h) => h.anchor),
  );

/**
 * 起点からのリンク（links）と起点へのリンク（backlinks）を、参照の関係にする。節を求めたときは、links のうち位置が節の中のものを section、
 * 位置の分からないものを note とし、位置が節の外のものは除く。ノート全体なら、どれも note
 */
export function connectionRelations(
  source: PublishedText,
  { heading, range }: ConnectionFocus,
  links: readonly LinkedNote[],
  backlinks: readonly Backlink[],
): ConnectionRelation[] {
  const anchors = anchorsIn(source, range);
  const outgoing = links.flatMap(({ note, revision, context }): ConnectionRelation[] => {
    const located = heading !== null && context !== null;
    if (located && !anchors.has(context.heading?.anchor ?? '')) return [];
    const evidence = linkEvidence(source, context);
    return [
      { note, revision, direction: 'outgoing', scope: located ? 'section' : 'note', evidence },
    ];
  });
  const incoming = backlinks.map(
    ({ note, revision, context }): ConnectionRelation => ({
      note,
      revision,
      direction: 'incoming',
      scope: 'note',
      evidence: linkEvidence({ id: note.id, revision }, context),
    }),
  );
  return [...outgoing, ...incoming];
}

/** 起点に書いた言及。text はかぎ括弧の中の文字かエラーコード、at は最初に出る位置（本文の先頭から数える） */
export interface Mention {
  text: string;
  at: number;
}

/** 起点の範囲で、読む画面に出るところに書いた言及 */
export interface ConnectionMentions {
  /** 「」『』の中の文字と、最初に出る位置（出た順） */
  titles: ReadonlyMap<string, number>;
  /** エラーコードごとの最初の言及（出た順に CONNECTION_CODES_MAX 個まで） */
  codes: readonly Mention[];
  /** CONNECTION_CODES_MAX を超えて、調べないコードがあるか */
  codesOmitted: boolean;
}

/** 本文の range から、題の候補（かぎ括弧の中の文字）とエラーコードを取り出す */
export function mentionsIn(body: string, range: BodyRange): ConnectionMentions {
  const text = visibleText(body, markupOf(body)).slice(range.start, range.end);
  const titles = new Map<string, number>();
  for (const quoted of quotedTexts(text)) {
    if (!titles.has(quoted.text)) titles.set(quoted.text, range.start + quoted.at);
  }
  const codes = [...firstCodes(text).values()];
  return {
    titles,
    codes: codes
      .slice(0, CONNECTION_CODES_MAX)
      .map((code) => ({ text: code.text, at: range.start + code.at })),
    codesOmitted: codes.length > CONNECTION_CODES_MAX,
  };
}

/** 本文の、読む画面に出ないところ（markup の hidden）を同じ長さの改行に替えたもの。位置は本文と変わらない */
function visibleText(body: string, { hidden }: Markup): string {
  let text = '';
  let from = 0;
  for (const { start, end } of hidden) {
    text += body.slice(from, start) + '\n'.repeat(end - start);
    from = end;
  }
  return text + body.slice(from);
}

/** 同じエラーコードか（英字の大小は区別しない）を比べる鍵 */
export const codeKey = (code: string) => code.toUpperCase();

/** 題か、本文の読む画面に出るところにあるエラーコードの鍵（重ならない）。検索の索引に入れ、つながりを調べるたびに本文を読み直さないようにする */
export const errorCodeKeysIn = ({ title, body }: { title: string; body: string }): string[] => [
  ...new Set([
    ...firstCodes(title).keys(),
    ...firstCodes(visibleText(body, markupOf(body))).keys(),
  ]),
];

/** エラーコードごとの、最初に出るところ（出た順） */
function firstCodes(text: string): Map<string, Mention> {
  const firsts = new Map<string, Mention>();
  for (const code of errorCodesIn(text)) {
    const key = codeKey(code.text);
    if (!firsts.has(key)) firsts.set(key, code);
  }
  return firsts;
}

/** 1 行の中で閉じた「」『』の中の文字（前後の空白は除き、空なら含めない）と、開く括弧の位置を、出た順に返す。入れ子は内も外も返す */
function quotedTexts(text: string): Mention[] {
  const quoted: Mention[] = [];
  /** まだ閉じていない括弧の位置。種類ごとに分けるので、片方の閉じ忘れがもう片方に響かない */
  let single: number[] = [];
  let double: number[] = [];
  for (const { 0: mark, index } of text.matchAll(/[「」『』\n]/g)) {
    if (mark === '\n') {
      single = [];
      double = [];
    } else if (mark === '「') single.push(index);
    else if (mark === '『') double.push(index);
    else {
      const at = (mark === '」' ? single : double).pop();
      if (at === undefined || index - at - 1 > QUOTED_TITLE_MAX_LENGTH) continue;
      const inside = text.slice(at + 1, index).trim();
      if (inside !== '') quoted.push({ text: inside, at });
    }
  }
  return quoted.toSorted((a, b) => a.at - b.at);
}

/** 起点の言及 mention から見つけたノート（かぎ括弧の中の文字と題が同じか、同じエラーコードがある） */
export interface FoundNote extends PublishedNote {
  mention: Mention;
}

/**
 * 候補の並び。group は小さいほど先で、かぎ括弧の中の文字と題が同じ（0 は起点のコードも題にある）、題に起点のコードがある（2）、
 * 本文にだけある（3）。at は起点での言及の位置で、題が同じならその言及、そうでなければいちばん先に並ぶコードのもの
 */
interface CandidateRank {
  group: number;
  at: number;
}

const byRank = (a: CandidateRank, b: CandidateRank) => a.group - b.group || a.at - b.at;

/**
 * 見つけたノートを、同じノートを 1 件にまとめて候補の順に並べる。題への言及があるもの、起点のコードが題にあるもの、起点での言及の位置、
 * 書いた人が古いとしていないもの、公開した日時の新しいもの、ID の大きいものの順。順番は見つけたコードごとに決まるので、コードごとの検索
 * （題にあるもの、古いとしていないもの、公開した日時の新しいもの、ID の大きいものの順）の先頭の n 件ずつを渡せば、まとめた並びの先頭の n 件は、すべてを渡したときと同じになる
 */
export function rankCandidates(
  mentions: ConnectionMentions,
  found: readonly FoundNote[],
): PublishedNote[] {
  const best = new Map<string, { candidate: PublishedNote; rank: CandidateRank }>();
  for (const { mention, note, revision } of found) {
    const rank = rankOf(mentions, note.title, mention);
    const current = best.get(note.id);
    if (current === undefined || byRank(rank, current.rank) < 0) {
      best.set(note.id, { candidate: { note, revision }, rank });
    }
  }
  return [...best.values()]
    .toSorted(
      (a, b) =>
        byRank(a.rank, b.rank) ||
        Number(a.candidate.note.status === 'outdated') -
          Number(b.candidate.note.status === 'outdated') ||
        b.candidate.note.updatedAt.getTime() - a.candidate.note.updatedAt.getTime() ||
        (a.candidate.note.id < b.candidate.note.id ? 1 : -1),
    )
    .map(({ candidate }) => candidate);
}

/** 両方のノートに付いているタグ。表記と順は起点のもの */
function sharedTagsOf(source: readonly string[], target: readonly string[]): string[] {
  const keys = new Set(target.map(tagKey));
  return source.filter((name) => keys.has(tagKey(name)));
}

/**
 * rankCandidates で並べた候補のうち、コードだけが同じものを、起点と共通のタグがあるものから先に並べ直す。題への言及があるものは、その前のまま。
 * タグを付けていないノートもあるので、共通のタグがなくても外さない
 */
export function preferSharedTags(
  sourceTags: readonly string[],
  { titles }: ConnectionMentions,
  candidates: readonly PublishedNote[],
): PublishedNote[] {
  const groupOf = ({ note }: PublishedNote) => {
    if (titles.has(note.title)) return 0;
    return sharedTagsOf(sourceTags, note.tags).length > 0 ? 1 : 2;
  };
  return candidates.toSorted((a, b) => groupOf(a) - groupOf(b));
}

function rankOf(
  { titles, codes }: ConnectionMentions,
  title: string,
  mention: Mention,
): CandidateRank {
  const inTitle = firstCodes(title);
  const hasCode = (code: Mention) => inTitle.has(codeKey(code.text));
  const mentionedAt = titles.get(title);
  return mentionedAt === undefined
    ? { group: hasCode(mention) ? 2 : 3, at: mention.at }
    : { group: codes.some(hasCode) ? 0 : 1, at: mentionedAt };
}

/**
 * 起点 source の候補 target を挙げた理由を返す関数。title_mention、same_identifier（起点に出た順）の順。sameTitle は、読む人に並ぶ
 * 同じ題のノートがほかにもあるか。題も本文も同じ版のものを渡す。読む画面に出るところに理由がなければ空。
 * 起点の本文は候補ごとに読み直さない
 */
export function connectionReasonsFrom(
  source: PublishedText & Pick<NoteSummary, 'tags'>,
  { titles, codes }: ConnectionMentions,
): (
  target: PublishedText & Pick<NoteSummary, 'title' | 'tags'>,
  sameTitle: boolean,
) => ConnectionReason[] {
  const sourceMarkup = markupOf(source.body);
  return (target, sameTitle) => {
    const targetMarkup = markupOf(target.body);
    const mentionedAt = titles.get(target.title);
    const titleCodes = firstCodes(target.title);
    const sharedTags = sharedTagsOf(source.tags, target.tags);
    const bodyCodes = firstCodes(visibleText(target.body, targetMarkup));
    return [
      ...(mentionedAt === undefined
        ? []
        : [
            {
              kind: 'title_mention',
              sameTitle,
              evidence: evidenceAt(source, sourceMarkup, mentionedAt, target.title),
            } as const,
          ]),
      ...codes.flatMap((code): ConnectionReason[] => {
        const key = codeKey(code.text);
        const found = bodyCodes.get(key);
        if (found === undefined && !titleCodes.has(key)) return [];
        return [
          {
            kind: 'same_identifier',
            identifier: code.text,
            evidence: evidenceAt(source, sourceMarkup, code.at, code.text),
            targetEvidence:
              found === undefined ? null : evidenceAt(target, targetMarkup, found.at, found.text),
            sharedTags,
          },
        ];
      }),
    ];
  };
}
