/**
 * ノートと版の中核モデル。
 * このパッケージは外部の製品（DB、検索、ストレージ、認証など）を一切 import しない。
 */

import { type BodyRange, mentionText, plainLine } from './markup.js';
import type { NoteRelation } from './relation.js';
import type { TokenScope } from './token.js';
import type { UserRole } from './user.js';

/**
 * 公開範囲。public は全員、restricted は持ち主が指定した人だけ、private は持ち主だけが読める。
 * restricted で読める人は、ノートごとに持つ（NoteAccessInfo の readerIds）
 */
export type Visibility = 'public' | 'restricted' | 'private';

/** 書いたのが人か AI（トークン経由のエージェント）か */
export type AuthorType = 'human' | 'agent';

export type NoteStatus = 'normal' | 'outdated';

/** 「この情報は古い」の印。successorId は、代わりに読む新しいノート（選んでいなければ null）で、normal なら必ず null */
export interface OutdatedState {
  status: NoteStatus;
  successorId: string | null;
}

/** 印のない状態 */
export const NOT_OUTDATED: OutdatedState = { status: 'normal', successorId: null };

/**
 * 「この情報は古い」の印の変更。省いたものは変えない。
 * 新しいノートだけを変えるときは status を省く。印を外したことを知らない画面から選んでも、印を付け直さないため
 */
export interface StatusChange {
  status?: NoteStatus | undefined;
  successorId?: string | null | undefined;
  expectedSuccessorId?: string | null | undefined;
  successorRevision?: number | undefined;
}

export type SuccessorError =
  'successor_unavailable' | 'successor_replaced' | 'successor_republished' | 'successor_cycle';

/** 保存する時点の案内先・公開版と照合する。読める範囲ですでに循環している案内にもつながない。 */
export function checkSuccessor(
  id: string,
  current: OutdatedState,
  change: StatusChange,
  revision: number | null,
  links: ReadonlyMap<string, Pick<OutdatedState, 'successorId'>>,
  readable: (id: string) => boolean,
): SuccessorError | null {
  const { successorId, expectedSuccessorId, successorRevision } = change;
  // 別の画面が印を外していれば、リンクだけの操作では何も変えず、照合の失敗も返さない。
  if (current.status === 'normal' && change.status === undefined) return null;
  // 印の解除はリンクも消す。古い画面が確認した相手を送らなければ、案内なしとして照合する。
  if (change.status === 'normal') {
    if (current.status === 'normal') return null;
    const visible =
      current.successorId && readable(current.successorId) ? current.successorId : null;
    return visible === (expectedSuccessorId ?? null) ? null : 'successor_replaced';
  }
  // 読めない案内先も画面ではリンクなし。存在を知らせず、新しいリンクを選べるようにする。
  if (expectedSuccessorId === null) {
    if (current.successorId !== null && readable(current.successorId)) return 'successor_replaced';
  } else if (expectedSuccessorId !== undefined && expectedSuccessorId !== current.successorId) {
    return 'successor_replaced';
  }
  if (successorId == null) return null;
  if (revision === null) return 'successor_unavailable';
  if (successorRevision !== undefined && successorRevision !== revision)
    return 'successor_republished';

  const seen = new Set<string>();
  let next: string | null = successorId;
  while (next !== null) {
    if (next === id || seen.has(next)) return 'successor_cycle';
    // 読めない先で何がつながっているかを、保存の成否からも推測できないようにする。
    if (!readable(next)) return null;
    seen.add(next);
    next = links.get(next)?.successorId ?? null;
  }
  return null;
}

/** 印を change のとおりに変えたもの。変わらなければ current をそのまま返す。印がなければ、新しいノートは選べない */
export function changedStatus(current: OutdatedState, change: StatusChange): OutdatedState {
  const { status = current.status, successorId = current.successorId } = change;
  const next = { status, successorId: status === 'normal' ? null : successorId };
  const same = next.status === current.status && next.successorId === current.successorId;
  return same ? current : next;
}

/**
 * 操作する人。画面のログインからか、トークン経由（AI やスクリプト）かで持つものが違う。
 * トークンには管理者の権限を付けないので、役割は画面のログインにだけある
 */
export type Viewer =
  | { kind: 'session'; userId: string; role: UserRole }
  | { kind: 'token'; userId: string; tokenId: string; scopes: TokenScope[] };

/** 画面のログインのセッションで来た人。トークンからはさせない操作（トークンの発行など）は、これだけを受け取る */
export type SessionViewer = Extract<Viewer, { kind: 'session' }>;

/** トークンで来た人。トークンを持つ AI やスクリプトだけに要る操作（一時 URL の発行）は、これだけを受け取る */
export type TokenViewer = Extract<Viewer, { kind: 'token' }>;

/** viewer が書いたものの、書いた人の種類。画面のログインからなら人、トークン経由なら AI（エージェント） */
export function authorTypeOf(viewer: Viewer): AuthorType {
  return viewer.kind === 'session' ? 'human' : 'agent';
}

/** ノートの持ち主として表示する情報 */
export interface NoteOwner {
  id: string;
  handle: string;
  displayName: string;
  /** 退職などでアカウントが無効になった人 */
  disabled: boolean;
}

/** 書いた人の候補（GET /authors）。count は読む人に並べるノートのうち、その人が持ち主のものの数 */
export interface AuthorCount extends NoteOwner {
  count: number;
}

/** 人を探すときの、表示名とユーザー名のそろえ方。全角・半角、英字の大小とアクセント、アポストロフィをそろえる。仮名の濁点は残す */
export const foldName = (name: string): string =>
  name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    .replace(/([a-z])[\u0300-\u036f]+/g, '$1')
    .normalize('NFC');

/** 表示名は、姓と名の間の空白を問わずに比べる */
export const withoutSpaces = (name: string): string => name.replaceAll(' ', '');

/**
 * 人（書いた人・@ユーザー名 で呼ぶ人）を探す文字のそろえ方。foldName でそろえ、先頭の @ を除く（@ユーザー名 で探せる）。
 * 接続口は、表示名とユーザー名も foldName と同じくそろえてから比べる
 */
export function authorSearchText(q: string): string {
  return foldName(q).replace(/^@/, '');
}

/**
 * 一覧や検索に並べるノート。本文・変換済みの HTML は含めない。
 * 公開したノートは公開中の版の内容（題、タグ、絵文字、AI 生成の印、最後に書いたのが人か AI か、公開した日時）を見せる。
 * 一度も公開していないノートは本人の一覧にだけ並び、下書きの題と AI 生成の印を見せる（タグと絵文字はまだない）
 */
export interface NoteSummary {
  id: string;
  /** ノートの通し番号（作った順に 1 から振り、変わらない）。本文に #番号 と書くと、このノートへのリンクになる */
  number: number;
  owner: NoteOwner;
  /** 公開したことがあるか */
  published: boolean;
  title: string;
  tags: string[];
  /** 公開中の版の絵文字。付けていなければ null。まだ公開していないノートも null */
  emoji: string | null;
  /** 公開中の版の「AI 生成の印」。まだ公開していないノートは、題と同じく下書きのもの */
  aiGenerated: boolean;
  /** 公開中の版の番号。まだ公開していなければ null */
  revision: number | null;
  visibility: Visibility;
  status: NoteStatus;
  createdByType: AuthorType;
  lastEditedByType: AuthorType;
  createdAt: Date;
  /** 公開したノートは公開した日時、まだ公開していないノートは下書きを更新した日時 */
  updatedAt: Date;
}

/** ほかの人に見せる、公開中の版の内容 */
export interface Note extends NoteSummary {
  inherited?: boolean;
  published: true;
  /** Markdown の原文 */
  body: string;
  /** 公開するときに変換・無害化した HTML */
  renderedHtml: string;
  /** 公開するときに本文から取り出した見出し（出現順） */
  headings: NoteHeading[];
  /** 公開中の版の番号 */
  revision: number;
  /** 初めて公開した日時（公開範囲は問わない）。公開し直しても変わらない */
  firstPublishedAt: Date;
  /** ゴミ箱に移した日時 */
  deletedAt: Date | null;
  /** コメントを受け付けるか（持ち主が選ぶ）。版ではなくノートの設定なので、公開しても変わらない */
  acceptsComments: boolean;
  /**
   * 「この情報は古い」としたノートの、代わりに読む新しいノートの ID。選んでいなければ null。
   * 読む人がそのノートを読めるとは限らないので、そのまま見せない（findSuccessor）
   */
  successorId: string | null;
  /** 読める人として持ち主が指定した人の ID。visibility が restricted でなければ空。読む人には見せない */
  readerIds: string[];
  /** 共同編集者の ID。非公開ノートでは空。読む人には見せない */
  coEditorIds: string[];
}

/** 本文の見出し。anchor は HTML の見出しの id と同じで、見出しの節を指すのに使う */
export interface NoteHeading {
  depth: number;
  text: string;
  anchor: string;
  /** 原文で見出しが始まる位置（文字列の添字） */
  offset: number;
}

/**
 * 本文の中の内部リンクのまわり。バックリンクに、リンク元のどこでどう参照しているかを添える。
 * 公開するときに、公開する版の本文から取り出す（RenderedMarkdown.linkContexts）
 */
export interface LinkContext {
  /** リンクのある節の見出し（リンクより前にある最上位の見出しのうち、最後のもの）。最初の見出しより前なら null */
  heading: { text: string; anchor: string } | null;
  /** リンクを含む一文の平文（画像や添付の中身は含めない）。リンクだけの行と見出しの中のリンクは空 */
  sentence: string;
}

/** 公開中の版の本文から出ているリンク。リンク先ごとに 1 つで、まわりは本文で最初に出てくるリンクのもの */
export interface OutgoingLink {
  targetId: string;
  /** この機能より前に公開したまま、まだ公開し直していないノートのリンクは null */
  context: LinkContext | null;
}

/** 公開したノートの見出しと、公開中の版の番号。見出しの題・タグ・絵文字は revision の版のもの */
export interface PublishedNote {
  note: NoteSummary;
  revision: number;
}

/** 公開ノートの見出しと、公開中の版の Markdown の原文。公開ノートの一括の書き出しに使う */
export interface PublicNote extends NoteSummary {
  body: string;
}

/** ノートへリンクしているノート（バックリンク）の 1 件。context は、リンクしているノートの公開中の版（revision）の本文から取り出したもの */
export interface Backlink extends PublishedNote {
  context: LinkContext | null;
}

/** ノートからリンクしている、公開したノートの 1 件。context は、リンク元のノートの公開中の版の本文から取り出したもの */
export interface LinkedNote extends PublishedNote {
  context: LinkContext | null;
}

/** 内部リンクの下見の 1 件。リンク先の公開中の版の見出しと抜粋 */
export interface LinkPreview {
  note: NoteSummary;
  /** 公開中の版の本文の書き出し。この機能より前に公開したまま、まだ公開し直していないノートは null */
  excerpt: string | null;
}

/**
 * anchor の見出しの節の範囲。見出しから、次の同じかより浅い見出しの前まで（なければ本文の終わりまで）で、深い見出しは含める。
 * その見出しがなければ null
 */
export function sectionRange(
  note: Pick<Note, 'body' | 'headings'>,
  anchor: string,
): BodyRange | null {
  const index = note.headings.findIndex((h) => h.anchor === anchor);
  const heading = note.headings[index];
  if (heading === undefined) return null;
  const next = note.headings.slice(index + 1).find((h) => h.depth <= heading.depth);
  return { start: heading.offset, end: next?.offset ?? note.body.length };
}

/** anchor の見出しの節（sectionRange）の Markdown。その見出しがなければ null */
export function noteSection(note: Pick<Note, 'body' | 'headings'>, anchor: string): string | null {
  const range = sectionRange(note, anchor);
  return range && note.body.slice(range.start, range.end);
}

/** いま編集している人。人の編集セッションが開いている間だけある */
export interface NoteEditing {
  /** 同じ人が同時刻に編集を始め直しても、前の編集と区別する番号 */
  generation: number;
  editor: NoteOwner;
  /** 書き始めたか、引き継いだ日時 */
  startedAt: Date;
  /** 最後に書いた日時。引き継いでからまだ書いていなければ null */
  lastEditedAt: Date | null;
}

/** 持ち主と共同編集者だけが見る下書き（ノート本体の最新の内容）。書く画面と AI の書き込みはこれを読む */
export interface NoteDraft {
  trashGeneration: number;
  inherited?: boolean;
  id: string;
  ownerId: string;
  visibility: Visibility;
  /** 読める人として指定した人（ユーザー名の順）。visibility が restricted でなければ空 */
  readers: NoteOwner[];
  /** 共同編集者（ユーザー名の順）。非公開ノートでは空 */
  coEditors: NoteOwner[];
  /** いま編集している人。だれも編集していなければ null */
  editing: NoteEditing | null;
  deletedAt: Date | null;
  title: string;
  /** 表記をそろえたタグ（付けた順）。公開するとほかの人に見える */
  tags: string[];
  /** 下書きの絵文字（絵文字 1 文字）。付けていなければ null。公開するとほかの人に見える */
  emoji: string | null;
  /**
   * 下書きの「AI 生成の印」（書いた人の申告。本文の半分以上を AI が書いたときの目安）。公開するとほかの人に見える。
   * トークン（API・MCP）の書き込みでも自動では付けも外しもしない。そこから書いたからといって、AI が書いた文章とは限らないため
   */
  aiGenerated: boolean;
  /** Markdown の原文 */
  body: string;
  /** 下書きの、ほかのノートとの種類のある関係（付けた順）。相手を読める人にだけ見せる。公開すると公開する版に写る */
  relations: NoteRelation[];
  /** 公開中の版（まだ公開していなければ、何も付いていない）と、関係が違うか */
  relationsChanged: boolean;
  /** 楽観ロック用。本文を変える操作のたびに上がる */
  version: number;
  /** 公開中の版の番号。まだ公開していなければ null */
  publishedRevision: number | null;
  /** 公開中の版と違う内容があるか。「公開する」で見せられるものがあるか */
  hasUnpublishedChanges: boolean;
  /**
   * 公開中の版と違う内容を、トークン（AI）が公開のあとに一度でも書いたか（まだ公開していなければ、作ってから）。
   * lastEditedByType は人が 1 文字直すと human に戻り、AI が変えたことを公開する前に見落とすので、次に公開するか、人が AI の書いたものを含まない版に戻すまで残す
   */
  hasUnpublishedAgentEdits: boolean;
  /** 持ち主が自分のノートの一覧の先頭に留めているか */
  pinned: boolean;
  /** コメントを受け付けるか。Note の acceptsComments と同じ */
  acceptsComments: boolean;
  /** outdated なら、持ち主がこのノートの情報は古いとしている。clearOutdated を付けて公開したときだけ、公開で外れる */
  status: NoteStatus;
  createdByType: AuthorType;
  /** 下書きを最後に書いた人の種類。食い違ったときに AI の書き込みかを見せる */
  lastEditedByType: AuthorType;
  updatedAt: Date;
}

/** 下書きの題と、下書きを読める人（canReadDraft）を決めるもの */
export type DraftHead = Pick<NoteDraft, 'id' | 'title' | 'ownerId' | 'coEditors' | 'deletedAt'> & {
  /** ノートの通し番号 */
  number: number;
};

/** 題のない下書きの仮見出しの長さの上限（文字数）。切ったところに付ける「…」は数えない */
export const PROVISIONAL_TITLE_MAX_LENGTH = 30;

/**
 * 仮見出しを探す本文の先頭の範囲（文字数）。仮見出しは本文の書き出しから取るものなので、先頭だけを見れば足りる。
 * GET /me/drafts は下書きごとにこれを同期で呼ぶので、手間を本文の長さによらず抑える
 */
export const PROVISIONAL_TITLE_SCAN_LENGTH = 8000;

/**
 * 一覧で仮見出しと書き出しを作るために読む、本文の先頭の長さ。取り出す範囲の終わりから始まる秘密情報も、
 * 後ろまで読んで見つけられるよう、取り出す範囲の 2 倍にする。これより長い秘密の鍵は、withRecoveryPreviews が始まりの行で見分ける
 */
export const BODY_START_LENGTH = PROVISIONAL_TITLE_SCAN_LENGTH * 2;

/** 1 行で囲むものとして見る引用とリストの段の上限。ふだんの文書の入れ子はこれで足りる。深い記号は行の文字として読む */
export const PROVISIONAL_TITLE_MAX_NESTING = 10;

/** 行頭の引用・見出し・リスト・番号・タスクの記法（重ねて書いたものも）。> のほかは後ろに空白が要る */
const BLOCK_MARKERS = /^\s*(?:(?:>|(?:#{1,6}|[-*+]|\d{1,9}[.)]|\[[ xX]\])(?=\s|$))\s*)*/;
/** 引用の記号。字下げは 3 つまでで、後ろの空白 1 つまでを記号に含める */
const QUOTE_MARKER = /^ {0,3}> ?/;
/**
 * リストの記号。後ろの空白 1〜4 つまでを含め、その幅が中身の字下げになる。空白がそれより多ければ、2 つめからは中身（字下げのコード）。
 * 後ろに何もなければ空の項目で、記号だけに合う
 */
const LIST_MARKER = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?: {1,4}(?=\S)| (?= {4,}\S)|(?=\s*$))/;
/** 段落の次の行で新しいリストを始められない記号（1 以外の番号と、空の項目）。段落の続きの文になる */
const NOT_INTERRUPTING = /^ {0,3}(?:(?!1[.)])\d{1,9}[.)] |(?:[-*+]|\d{1,9}[.)]) *$)/;
/** コードブロックを開く行。字下げは 3 つまでで、` か ~ を 3 つ以上並べる。` の後ろの info にはバッククォートを書けない */
const FENCE_OPEN = /^ {0,3}(?:(`{3,})[^`]*$|(~{3,}))/;
/** コードブロックを閉じる行。記号のほかは何も書かない */
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

/** 空行までを HTML のブロックにするタグ（CommonMark の 6 つめの始まり方） */
const HTML_BLOCK_TAG =
  /^<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?=\s|\/?>|$)/i;
/** タグ 1 つだけの行。どのタグでも空行までを HTML のブロックにするが、段落の途中では始まらない（7 つめの始まり方） */
const HTML_LONE_TAG =
  /^<(?:\/[a-z][a-z\d-]*\s*|[a-z][a-z\d-]*(?:\s+[a-z_:][\w.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?)>\s*$/i;
/** 決まった文字のある行で終わる HTML のブロックの、始まりと終わり（1〜5 つめの始まり方） */
const HTML_CLOSED_BLOCKS: readonly { open: RegExp; close: RegExp }[] = [
  { open: /^<!--/, close: /-->/ },
  {
    open: /^<(?:script|pre|style|textarea)(?=\s|>|$)/i,
    close: /<\/(?:script|pre|style|textarea)>/i,
  },
  { open: /^<\?/, close: /\?>/ },
  { open: /^<![a-z]/i, close: />/ },
  { open: /^<!\[CDATA\[/, close: /\]\]>/ },
];

/** 中の行を段落やリストと読まないブロック（コードブロックと、書いた文字のまま出す HTML のブロック） */
interface RawBlock {
  /** 始まりの行だけで終わったか */
  ended: boolean;
  /** 続く行（引用とリストの記号を除いた残り）が、ブロックの最後の行か */
  ends(line: string): boolean;
}

/**
 * 行（引用とリストの記号を除いた残り）が始めるブロック。始めなければ null。
 * continues は、前の行の段落の続きになりうる行か
 */
function rawBlockOf(rest: string, continues: boolean): RawBlock | null {
  const fence = FENCE_OPEN.exec(rest);
  const marker = fence?.[1] ?? fence?.[2];
  if (marker !== undefined) {
    // 同じ記号を開いたときと同じ数以上並べ、ほかに何も書いていない行で閉じる
    const ends = (line: string) => {
      const close = FENCE_CLOSE.exec(line)?.[1] ?? '';
      return close[0] === marker[0] && close.length >= marker.length;
    };
    return { ended: false, ends };
  }
  const html = /^ {0,3}(<.*)$/.exec(rest)?.[1];
  if (html === undefined) return null;
  const closed = HTML_CLOSED_BLOCKS.find(({ open }) => open.test(html));
  if (closed !== undefined) {
    return { ended: closed.close.test(html), ends: (line) => closed.close.test(line) };
  }
  return HTML_BLOCK_TAG.test(html) || (!continues && HTML_LONE_TAG.test(html))
    ? { ended: false, ends: (line) => line.trim() === '' }
    : null;
}

/** # の見出しと区切り線の行 */
const HEADING_OR_RULE = /^ {0,3}(?:#{1,6}(?= |$)|([-*_])(?: *\1){2,} *$)/;
/** 段落の下に書いて、その段落を見出しにする行 */
const HEADING_UNDERLINE = /^ {0,3}(?:=+|-+) *$/;

/** コードブロックを囲む引用とリスト。リストは中身の字下げの幅を持つ */
type Container = { kind: 'quote' } | { kind: 'list'; indent: number };

/** 行頭の引用とリストの記号を外から順に除き、囲むものと残りを返す */
function openContainers(
  line: string,
  max = PROVISIONAL_TITLE_MAX_NESTING,
): { containers: Container[]; rest: string } {
  const containers: Container[] = [];
  let rest = line;
  // * * * のような区切り線は、リストの記号に見えても囲むものではない
  while (containers.length < max && !HEADING_OR_RULE.test(rest)) {
    const quote = QUOTE_MARKER.exec(rest)?.[0];
    if (quote !== undefined) {
      containers.push({ kind: 'quote' });
      rest = rest.slice(quote.length);
      continue;
    }
    const list = LIST_MARKER.exec(rest)?.[0];
    if (list === undefined) return { containers, rest };
    // 空の項目の中身は、記号の幅に空白 1 つを足した字下げから
    const isEmpty = rest.trim() === list.trim();
    containers.push({ kind: 'list', indent: list.length + (isEmpty ? 1 : 0) });
    rest = rest.slice(list.length);
  }
  return { containers, rest };
}

/** 前の行までに開いた引用とリストのうち、この行でも外から続いているものの数と、その記号と字下げを除いた残りを返す */
function matchContainers(line: string, containers: Container[]): { matched: number; rest: string } {
  let rest = line;
  let matched = 0;
  for (const container of containers) {
    if (container.kind === 'quote') {
      const quote = QUOTE_MARKER.exec(rest)?.[0];
      if (quote === undefined) break;
      rest = rest.slice(quote.length);
    } else if (rest.trim() !== '') {
      // リストの中は空行を挟める。空でない行は、中身の字下げに届かなければリストを終える
      if (!rest.startsWith(' '.repeat(container.indent))) break;
      rest = rest.slice(container.indent);
    }
    matched++;
  }
  return { matched, rest };
}

/**
 * 題のない下書きを、本人が一覧で見分けるための仮見出し。
 * 本文の先頭 PROVISIONAL_TITLE_SCAN_LENGTH 文字に収まる行のうち、コードと HTML のブロックの外にあって文字か数字を含む最初の行から、
 * 行頭の記法と、強調・リンクなどの記号を除き（plainLine）、空白をまとめて、PROVISIONAL_TITLE_MAX_LENGTH 文字で切る。
 * そういう行がなければ（空の本文、コードかコメントだけの本文、先頭の範囲に文字のある行がない本文）null。
 * コードブロックは CommonMark に沿って、引用やリストの中のもの（PROVISIONAL_TITLE_MAX_NESTING 段まで）も、それらが終わると閉じることも扱う
 */
export function provisionalTitleOf(body: string): string | null {
  for (const text of textLines(body)) return cutTo(text, PROVISIONAL_TITLE_MAX_LENGTH);
  return null;
}

/** 自分のノートの一覧に出す書き出しの長さの上限（文字数）。切ったところに付ける「…」は数えない */
export const OPENING_MAX_LENGTH = 80;

/**
 * 自分のノートの一覧で、題の下に出す書き出し。仮見出しと同じ決まりで選んだ行（textLines）を、題があれば最初から、
 * 題がなければ（最初の行を仮見出しに使うので）次から、空白でつないで短く切る。1 行だけにすると、議事録のように
 * 見出しのそろったノートがどれも同じ書き出しになる。出せる行がなければ null
 */
export function openingOf({ title, body }: Pick<NoteDraft, 'title' | 'body'>): string | null {
  let skip = title.trim() === '' ? 1 : 0;
  let opening = '';
  for (const text of textLines(body)) {
    if (skip-- > 0) continue;
    opening = opening === '' ? text : `${opening} ${text}`;
    if ([...opening].length > OPENING_MAX_LENGTH) break;
  }
  return opening === '' ? null : cutTo(opening, OPENING_MAX_LENGTH);
}

/** 未完了タスクの一覧に出す文の長さの上限（文字数）。切ったところに付ける「…」は数えない */
export const TASK_TEXT_MAX_LENGTH = 200;

/**
 * 未完了タスクの一覧に 1 つのノートから取り出すタスクの数の上限。どのタスクにも見出しと親の名前を添えるので、
 * 上限がないと、短いタスクを並べた本文から、本文の何十倍もの応答ができる
 */
export const OPEN_TASKS_MAX = 500;

/** 済んでいないタスクの、リストの記号より後ろ。後ろに文が要る */
const OPEN_TASK = /^\[ \]\s+(\S.*)$/;

const taskText = (line: string) =>
  cutTo(plainLine(line).replace(/\s+/g, ' ').trim(), TASK_TEXT_MAX_LENGTH);
export interface OpenTask {
  heading?: string;
  parent?: string;
  continuation?: string;
  quoted?: boolean;
  text: string;
  /** 本文の行番号（1 から） */
  line: number;
}

/**
 * 本文の済んでいないタスク（リストの記号と同じ行に書いた `[ ]`）の文を、空白をまとめて上から順に返す。コードブロックと HTML のブロック（コメントを含む）の中のものは除く。
 * 一覧で同じ文のタスクを見分けられるよう、見出し・親の名前・続きの文・引用かどうかも返す。
 * 字下げした行は、囲む引用とリストによって入れ子の項目にもコードにもなるので、CommonMark に沿って囲むものを行をまたいで追う
 * （PROVISIONAL_TITLE_MAX_NESTING 段まで）。仮見出しと違って本文の後ろにもあるので、全体を 1 度だけ読む。
 * 取り出すのは max 件までで、その先にもまだあれば more が true になる。
 * handles は、tasks と同じ順の、そのタスクの文と続きで呼んでいる人のユーザー名（handlesIn が取り出したもの）。一覧に出す文は切るので、切る前の文から取り出す
 */
export function openTasksOf(
  body: string,
  handlesIn: (text: string) => string[] = () => [],
  max = OPEN_TASKS_MAX,
): { tasks: OpenTask[]; handles: string[][]; more: boolean } {
  const tasks: OpenTask[] = [];
  const handles: string[][] = [];
  const called = (line: string) => handlesIn(mentionText(line));
  let heading: string | undefined;
  const parents = new WeakMap<Container, string>();
  let previousLine = '';
  let current: OpenTask | undefined;
  function append(line: string) {
    if (!current) return;
    handles.at(-1)?.push(...called(line));
    if (current.continuation && [...current.continuation].length > TASK_TEXT_MAX_LENGTH) return;
    current.continuation = cutTo(
      [current.continuation, taskText(line)].filter(Boolean).join(' '),
      TASK_TEXT_MAX_LENGTH,
    );
  }
  /** いま開いている引用とリスト */
  let open: Container[] = [];
  /** 中にいるコードか HTML のブロック。外なら null */
  let raw: RawBlock | null = null;
  /** 前の行が段落か。段落の続きの行は、字下げしてもコードにならず、引用やリストの記号を省ける */
  let inParagraph = false;
  /** 前の行が、まだ中身のないリストの項目か。空行が続けば項目は終わる */
  let inEmptyItem = false;
  for (const [index, line] of body.split(/\r\n?|\n/).entries()) {
    const previous = previousLine;
    previousLine = line;
    const { matched, rest: inner } = matchContainers(expandTabs(line), open);
    if (raw !== null && matched === open.length) {
      if (raw.ends(inner)) raw = null;
      continue;
    }
    raw = null;
    if (inner.trim() === '') {
      open = open.slice(0, inEmptyItem && matched === open.length ? -1 : matched);
      inParagraph = false;
      inEmptyItem = false;
      continue;
    }
    // 囲むものがすべて続いている段落の次の行。リストの始め方に決まりがあり、下線で見出しにもなる
    const continues = inParagraph && matched === open.length;
    if (continues && HEADING_UNDERLINE.test(inner)) {
      if (open.length === 0) heading = taskText(previous);
      inParagraph = false;
      continue;
    }
    if (continues && NOT_INTERRUPTING.test(inner)) {
      append(inner);
      continue;
    }
    const { containers, rest } = openContainers(inner, PROVISIONAL_TITLE_MAX_NESTING - matched);
    const block = rawBlockOf(rest, inParagraph && containers.length === 0);
    const isText = block === null && !HEADING_OR_RULE.test(rest) && rest.trim() !== '';
    if (inParagraph && containers.length === 0 && isText) {
      append(rest);
      continue;
    }
    current = undefined;
    open = [...open.slice(0, matched), ...containers];
    raw = block?.ended ? null : block;
    inParagraph = isText && !rest.startsWith('    ');
    const item = containers.at(-1);
    inEmptyItem = item?.kind === 'list' && rest.trim() === '';
    if (open.length === 0 && /^ {0,3}#{1,6}(?: |$)/.test(rest)) {
      heading = taskText(rest.replace(/^ *#+/, '').trimEnd().replace(/ #+$/, ''));
    }
    if (item?.kind !== 'list') {
      // 記号だけの行で始まる項目は、次の段落がその項目の名前になる。
      const enclosing = open.at(-1);
      if (inParagraph && enclosing?.kind === 'list' && !parents.has(enclosing)) {
        const label = taskText(rest);
        // 空の名前を残すと、親を探すときにここで止まり、外側の名前を拾えない。
        if (label) parents.set(enclosing, label);
      }
      continue;
    }
    const text = OPEN_TASK.exec(rest)?.[1];
    const name = taskText(text ?? rest.replace(/^\[[xX]\]\s+/, ''));
    // 空なら子から外側の親までさかのぼれるよう、名前を登録しない。
    if (name) parents.set(item, name);
    if (text === undefined) continue;
    if (tasks.length === max) return { tasks, handles, more: true };
    const ancestor = open.slice(0, -1).findLast((container) => parents.has(container));
    const parent = ancestor && parents.get(ancestor);
    current = {
      text: name,
      line: index + 1,
      ...(heading && { heading }),
      ...(parent && { parent }),
      ...(open.some((container) => container.kind === 'quote') && { quoted: true }),
    };
    tasks.push(current);
    handles.push(called(text));
  }
  return { tasks, handles, more: false };
}

/** tab を、CommonMark と同じ 4 桁ごとの位置までの空白にする */
function expandTabs(line: string): string {
  if (!line.includes('\t')) return line;
  let expanded = '';
  for (const part of line.split(/(?<=\t)/)) {
    const text = part.replace('\t', '');
    expanded += text;
    if (text !== part) expanded += ' '.repeat(4 - (expanded.length % 4));
  }
  return expanded;
}

/**
 * 文字数（コードポイントの数）で max までに切り、切ったら「…」を付ける。
 * 切らないときも新しい文字列にする。text は本文から切り出したもので、そのまま返すと、受け取った側が持つ間、本文がメモリーに残る（V8）
 */
export function cutTo(text: string, max: number): string {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('');
}

/** 本文の先頭の範囲の、コードと HTML のブロックの外にあって文字か数字を含む行を、記法の記号を除き空白をつめて、上から順に返す */
function* textLines(body: string): Generator<string> {
  const lines = body.slice(0, PROVISIONAL_TITLE_SCAN_LENGTH).replace(/\r\n?/g, '\n').split('\n');
  // 範囲で切れた最後の行は、行の途中かもしれないので使わない
  if (body.length > PROVISIONAL_TITLE_SCAN_LENGTH) lines.pop();
  /** いま中にいるコードか HTML のブロックと、それを囲む引用・リスト。外なら null */
  let raw: { block: RawBlock; containers: Container[] } | null = null;
  /** 前の行が文字のある行（段落）か */
  let inParagraph = false;
  for (const line of lines) {
    const continues = inParagraph;
    inParagraph = false;
    if (raw !== null) {
      const { matched, rest } = matchContainers(line, raw.containers);
      if (matched === raw.containers.length) {
        if (raw.block.ends(rest)) raw = null;
        continue;
      }
      // 囲む引用かリストが終わったので、ブロックも終わり、この行は外の行として読む
      raw = null;
    }
    const { containers, rest } = openContainers(line);
    const block = rawBlockOf(rest, continues && containers.length === 0);
    if (block !== null) {
      if (!block.ended) raw = { block, containers };
      continue;
    }
    // 段落の途中のタグだけの行は、ノートを見分ける手がかりにならない
    if (HTML_LONE_TAG.test(rest.trimStart())) {
      inParagraph = true;
      continue;
    }
    // 段落の前の、4 つ以上の空白か tab で始まる行は字下げのコードブロック
    if (/^(?: {4}|\t)/.test(rest)) continue;
    const text = plainLine(rest.replace(BLOCK_MARKERS, '')).replace(/\s+/g, ' ').trim();
    if (!/[\p{L}\p{N}]/u.test(text)) continue;
    inParagraph = !HEADING_OR_RULE.test(rest);
    yield text;
  }
}

/** ゴミ箱に移したノートを完全に消すまでの日数 */
export const TRASH_RETENTION_DAYS = 30;

/** ゴミ箱に移したときの記録 */
export interface NoteTrash {
  /** ゴミ箱に移した日時 */
  deletedAt: Date;
  /** 完全に消す予定の日時。移した日時の TRASH_RETENTION_DAYS 日後で、過ぎたら完全削除のジョブが消す */
  purgeAfter: Date;
}

/** ゴミ箱の一覧に並べるノート。本人にだけ見せるので、題は下書きのもの。件数に上限がないので、本文は持たない */
export interface TrashedNote
  extends NoteTrash,
    Pick<NoteDraft, 'id' | 'title' | 'visibility' | 'readers' | 'coEditors' | 'publishedRevision'> {
  /** ノートの通し番号 */
  number: number;
  trashGeneration: number;
  dailyDate?: string;
}

export interface NoteAccessInfo {
  ownerId: string;
  visibility: Visibility;
  /** visibility が restricted のとき、読める人として持ち主が指定した人の ID。ほかの公開範囲では見ない */
  readerIds: readonly string[];
  /** 持ち主が選んだ共同編集者の ID。非公開ノートにはいない（「非公開は持ち主だけのもの」という約束を変えないため） */
  coEditorIds: readonly string[];
  deletedAt: Date | null;
}

/**
 * ノートを読めるかどうか。
 * - 公開ノートは全員が読める
 * - 指定した人だけのノートは、本人と、本人が指定した人と、共同編集者が読める
 * - 非公開ノートは本人だけ
 * - 自分に見せていないノート（他人の非公開と、指定されていないもの）も、管理者は画面のログインからに限り読める（監査ログ必須）。
 *   トークン経由では、管理者でも読めない
 * - ゴミ箱のノートは、本人にも管理者にも読めない。本人はゴミ箱の一覧と戻す操作からだけ扱える
 */
export function canRead(note: NoteAccessInfo, viewer: Viewer): boolean {
  if (note.deletedAt !== null) return false;
  return isSharedWith(note, viewer.userId) || isAdminOverride(note, viewer);
}

/** 持ち主がノートを userId の人に見せているか（本人を含む）。ゴミ箱にあるかは見ない */
function isSharedWith(note: NoteAccessInfo, userId: string): boolean {
  if (note.ownerId === userId) return true;
  switch (note.visibility) {
    case 'public':
      return true;
    case 'restricted':
      return note.readerIds.includes(userId) || note.coEditorIds.includes(userId);
    case 'private':
      return false;
  }
}

/** 公開範囲とゴミ箱の変更 change をすると、それまで読めなかった人が読めるようになるか（管理者として読む場合は数えない） */
export function widensAudience(
  current: Pick<NoteDraft, 'ownerId' | 'visibility' | 'readers' | 'coEditors' | 'deletedAt'>,
  change: Pick<NoteAccessInfo, 'visibility' | 'readerIds' | 'coEditorIds'> & {
    trash: object | null;
  },
): boolean {
  if (change.trash !== null || change.visibility === 'private') return false;
  if (change.visibility === 'public') {
    return current.deletedAt !== null || current.visibility !== 'public';
  }
  const access = {
    ...current,
    published: true,
    readerIds: current.readers.map(({ id }) => id),
    coEditorIds: current.coEditors.map(({ id }) => id),
  };
  return [...change.readerIds, ...change.coEditorIds].some((id) => !isListedFor(access, id));
}

/** ゴミ箱になく公開されている、ログインした誰もが読めるノートか */
export function isPublic(note: NoteAccessInfo): boolean {
  return note.deletedAt === null && note.visibility === 'public';
}

/**
 * 一覧・検索など、ノートを並べる操作で userId の人に返すノートか。
 * ゴミ箱にない、公開したことのあるノートのうち公開ノートと userId の人が指定されたものと、ゴミ箱にない本人のノート
 * （非公開も、まだ公開していないものも）だけ。管理者でも、他人の非公開ノートと、自分が指定されていないノートは並べない
 */
export function isListedFor(
  note: NoteAccessInfo & { published: boolean },
  userId: string,
): boolean {
  if (note.deletedAt !== null) return false;
  return note.ownerId === userId || (note.published && isSharedWith(note, userId));
}

/** ノートの本文の種類。下書き（ノート本体の最新の内容）か、公開中の版 */
export type NoteBody = 'draft' | 'published';

/**
 * ノートの本文 body を userId の人に見せるか。公開中の版はノートが並ぶ（isListedFor）人に、下書きは本人と共同編集者にだけ見せる。
 * 添付ファイルを読めるかは、本文で使うファイルのうち、これで見せる本文のものかで決める
 */
export function isBodyShownTo(
  note: NoteAccessInfo & { published: boolean },
  body: NoteBody,
  userId: string,
): boolean {
  return body === 'published' ? isListedFor(note, userId) : isDraftShownTo(note, userId);
}

/** 持ち主が見せていないノートを、管理者として読む場合か（監査ログに記録が必要） */
export function isAdminOverride(note: NoteAccessInfo, viewer: Viewer): boolean {
  return viewer.kind === 'session' && viewer.role === 'admin' && !isSharedWith(note, viewer.userId);
}

/** 公開範囲・共同編集者・ゴミ箱など、ノートの扱いを決められるか。持ち主だけ。ゴミ箱のノートは戻すまで変えられない */
export function canManage(
  note: Pick<NoteAccessInfo, 'ownerId' | 'deletedAt'>,
  viewer: Viewer,
): boolean {
  return note.deletedAt === null && note.ownerId === viewer.userId;
}

/** 下書きを見せる人（持ち主と共同編集者）か。ゴミ箱のノートの下書きは、戻すまでだれにも見せない */
export function isDraftShownTo(
  note: Pick<NoteAccessInfo, 'ownerId' | 'coEditorIds' | 'deletedAt'>,
  userId: string,
): boolean {
  return note.deletedAt === null && (note.ownerId === userId || note.coEditorIds.includes(userId));
}

/**
 * 内容（題・タグ・本文など）を書き換え、公開できるか。持ち主と共同編集者で、下書きを読める人と同じ。
 * 同時に書けるのは 1 人だけで、ほかの人が編集している間は、できる人でも書けない
 */
export function canWrite(
  note: Pick<NoteAccessInfo, 'ownerId' | 'coEditorIds' | 'deletedAt'>,
  viewer: Viewer,
): boolean {
  return isDraftShownTo(note, viewer.userId);
}

/** 読んでいる人がそのノートにできること。画面は「編集する」と「いいね」を出すかをこれで決め、判定を写さない */
export interface NotePermissions {
  /** 内容を書き換えて公開できるか（持ち主と共同編集者） */
  edit: boolean;
  /** 公開範囲・共同編集者・ゴミ箱などを変えられるか（持ち主だけ） */
  manage: boolean;
  /**
   * いいねを付けたり取り消したりできるか。自分のノートにも付けられる。
   * 管理者が、持ち主が見せていないノートを読むときだけ false（ふつうの手続きでは見つからないノートなので、いいねの API は 404 を返す）
   */
  like: boolean;
}

export function notePermissions(note: NoteAccessInfo, viewer: Viewer): NotePermissions {
  return {
    edit: canWrite(note, viewer),
    manage: canManage(note, viewer),
    like: !isAdminOverride(note, viewer),
  };
}

/** ノートから、読めるか・書けるかの判定に使う情報を取り出す */
export function accessOf(note: Note): NoteAccessInfo {
  return {
    ownerId: note.owner.id,
    visibility: note.visibility,
    readerIds: note.readerIds,
    coEditorIds: note.coEditorIds,
    deletedAt: note.deletedAt,
  };
}

/**
 * userId の人がノートを読めるか。その人に知らせを送るかと、呼ぶ前に見せる「読めません」の印が、同じこの判断を使う。
 * 管理者でも、ほかの人の非公開ノートのことは知らせないので、管理者の権限は使わない
 */
export const readableBy = (note: Note, userId: string): boolean =>
  canRead(accessOf(note), { kind: 'session', userId, role: 'member' });

/** 下書きを読めるか。持ち主と共同編集者だけで、管理者でも他人の下書きは読めない。ゴミ箱のノートの下書きは、戻すまでだれにも読めない */
export function canReadDraft(
  { ownerId, coEditors, deletedAt }: Pick<NoteDraft, 'ownerId' | 'coEditors' | 'deletedAt'>,
  viewer: Viewer,
): boolean {
  return isDraftShownTo(
    { ownerId, coEditorIds: coEditors.map(({ id }) => id), deletedAt },
    viewer.userId,
  );
}
