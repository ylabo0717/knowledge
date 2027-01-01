import type { AuthorType, NoteOwner } from './note.js';
import type { NoteRelation } from './relation.js';

/**
 * 版を区切るきっかけ。
 * publish は「公開する」を押したとき。interrupted は、AI の書き込みか版の復元の前に、編集中の人のセッションを区切ったもの
 */
export type RevisionTrigger =
  'idle' | 'leave' | 'max_duration' | 'publish' | 'agent' | 'restore' | 'interrupted';

/** 版とフィードのしきい値 */
export interface RevisionSettings {
  /** 最後の編集からこの時間が経ったら区切る */
  idleMs: number;
  /** 1セッションの最大長 */
  maxSessionMs: number;
  /** 新規ノートをフィードに流す最小文字数 */
  newNoteMinChars: number;
  /** 更新をフィードに流す最小追加文字数（diffStats の added） */
  updateMinAddedChars: number;
  /** 更新をフィードに流す、前の版の文字数に対する追加の最小の割合（0〜1） */
  updateMinRatio: number;
  /** 同じノートをフィードに流す間隔 */
  feedCooldownMs: number;
}

export const defaultRevisionSettings: RevisionSettings = {
  idleMs: 10 * 60 * 1000,
  maxSessionMs: 60 * 60 * 1000,
  newNoteMinChars: 100,
  updateMinAddedChars: 200,
  updateMinRatio: 0.2,
  feedCooldownMs: 24 * 60 * 60 * 1000,
};

/**
 * 新しく作る版。タイトル・タグ・絵文字・AI 生成の印・本文は、版を作る時点のノートの下書きをそのまま写すので持たない。
 * フィードに流すかは版を作るときではなく公開するときに決める
 */
export interface NewRevision {
  id: string;
  number: number;
  authorId: string;
  authorType: AuthorType;
  /** AI の版なら、使われたトークンの ID */
  tokenId: string | null;
  startedAt: Date;
  endedAt: Date;
  charsAdded: number;
  charsRemoved: number;
  trigger: RevisionTrigger;
  /**
   * この版の内容に残っている、いちばん新しい AI の書き込みの版の番号。AI の版は自分の番号、人が続きを書いた版は前の版と同じ、
   * 人が戻した版は戻した先の版と同じ。AI が編集した下書きを複製してできた人の版は自分の番号。AI が書いていなければ null。公開中の版の番号より大きければ、公開のあとに AI が書いた内容がある
   */
  agentRevision: number | null;
}

/** AI が編集した下書きを複製してできた版か。人がふつうに書いた版は、ほかの版の番号を引き継ぐ */
export const copiesAgentEdits = (
  revision: Pick<NewRevision, 'number' | 'authorType' | 'agentRevision'>,
): boolean => revision.authorType === 'human' && revision.agentRevision === revision.number;

/** 版の一覧に並べる版 */
export interface RevisionSummary {
  number: number;
  /** 版を作った時点の下書きの題 */
  title: string;
  /** 書いた人（持ち主か共同編集者）。AI の版なら、そのトークンの持ち主 */
  author: NoteOwner;
  authorType: AuthorType;
  trigger: RevisionTrigger;
  /** 前の版（最初の版は空の本文）と比べて足した文字数と消した文字数。数え方は diffStats */
  charsAdded: number;
  charsRemoved: number;
  /** 版にした編集の始まりと終わり。人の版は編集セッションの開始と最終編集、AI の版と復元の版は書いた時刻 */
  startedAt: Date;
  endedAt: Date;
  /** 版を作った時刻 */
  createdAt: Date;
  /** NewRevision の agentRevision と同じ */
  agentRevision: number | null;
}

/**
 * 版の履歴を読む範囲。
 * all は本人が見るすべての版で、追加・削除文字数は 1 つ前の版と比べたもの。
 * shared はほかの人に見せた版だけで、追加・削除文字数は 1 つ前に見せた版と比べたもの
 */
export type RevisionScope = 'all' | 'shared';

/** 版の全文 */
export interface Revision extends RevisionSummary {
  /** 版を作った時点の下書きのタグ */
  tags: string[];
  /** 版を作った時点の下書きの絵文字。付けていなければ null */
  emoji: string | null;
  /** 版を作った時点の下書きの「AI 生成の印」。この版を書いたのが人か AI かは authorType */
  aiGenerated: boolean;
  /** 版を作った時点の下書きの本文（Markdown の原文） */
  body: string;
  /** 版を作った時点の下書きの関係。相手を読めない人には、あることも見せない */
  relations: NoteRelation[];
  /** 引用の照合用に指定したときだけ返す、公開時に保存した HTML。未公開の版は null */
  renderedHtml?: string | null;
}

/** 人が編集しているセッション */
export interface OpenSession {
  /** 編集している人のユーザー ID。区切ってできる版の作者になる */
  editorId: string;
  startedAt: Date;
  /** 最後に書いた日時。引き継いでからまだ書いていなければ null で、閉じても版を作らない */
  lastEditedAt: Date | null;
}

/** 編集中のセッションを、時間の経過だけで区切るべきか */
export function sessionCloseReason(
  session: Pick<OpenSession, 'startedAt' | 'lastEditedAt'>,
  now: Date,
  settings: RevisionSettings = defaultRevisionSettings,
): RevisionTrigger | null {
  const { startedAt, lastEditedAt } = session;
  if (now.getTime() - (lastEditedAt ?? startedAt).getTime() >= settings.idleMs) return 'idle';
  if (now.getTime() - startedAt.getTime() >= settings.maxSessionMs) return 'max_duration';
  return null;
}

/** 文字数は空白を除いて数える（日本語の文章を素直に数えるため） */
export function countChars(text: string): number {
  return [...text.replace(/\s/g, '')].length;
}

/** 公開するときに、フィードに流すかを決める材料 */
export interface PublicationDiff {
  /** 前に公開した版の本文。初めての公開なら null */
  previousBody: string | null;
  /** これから公開する本文 */
  body: string;
  /** このノートが最後にフィードに流れた時刻 */
  lastFeedAt: Date | null;
  now: Date;
}

export interface DiffStats {
  added: number;
  removed: number;
}

/** 本文を行に分ける。改行は書き込みの入口で LF にそろえるが、そろえる前に保存した版には CRLF のものがある */
const splitLines = (text: string): string[] => text.split(/\r\n?|\n/);

/**
 * 追加・削除文字数のおおまかな見積もり。
 * 行単位で比較し、消えた行と増えた行の文字数を数える。
 */
export function diffStats(previous: string, next: string): DiffStats {
  const count = (lines: string[]) => {
    const map = new Map<string, number>();
    for (const line of lines) map.set(line, (map.get(line) ?? 0) + 1);
    return map;
  };
  const before = count(splitLines(previous));
  const after = count(splitLines(next));
  let added = 0;
  let removed = 0;
  for (const [line, n] of after) {
    const extra = n - (before.get(line) ?? 0);
    if (extra > 0) added += countChars(line) * extra;
  }
  for (const [line, n] of before) {
    const missing = n - (after.get(line) ?? 0);
    if (missing > 0) removed += countChars(line) * missing;
  }
  return { added, removed };
}

/** 行の差分の 1 行。equal は両方にある行、delete は前の本文にだけある行、insert はあとの本文にだけある行 */
export interface DiffLine {
  op: 'equal' | 'delete' | 'insert';
  text: string;
}

/**
 * 差分を探す手間（比べる位置の数と、たどった同じ行の数）の上限。本文の長さに上限がなく、API の主スレッドで計算するので、
 * これを超えたら最小の差分を探すのをやめる。上限まで探すと 150 ミリ秒ほどかかり、40 MB ほど使う
 */
const DIFF_WORK_LIMIT = 10_000_000;

const linesOf = (text: string): string[] => (text === '' ? [] : splitLines(text));
const diffLines = (op: DiffLine['op'], lines: string[]): DiffLine[] =>
  lines.map((text) => ({ op, text }));

/**
 * 2 つの本文の、行ごとの差分（Myers の方法）。同じ行と消した行を並べると before に、同じ行と足した行を並べると after になる。
 * 変わった行の数が最も少ない差分を返し、ひとまとまりの変更では消した行を先に並べる。空の本文は行のないものとして比べる。
 * 先頭と末尾の同じ行を除いた範囲で探し、探す手間が上限を超えたら、その範囲をすべて消してすべて足したものとして返す
 */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = linesOf(before);
  const b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const changed = shortestEdit(a.slice(start, endA), b.slice(start, endB));
  return [
    ...diffLines('equal', a.slice(0, start)),
    ...(changed === null
      ? [...diffLines('delete', a.slice(start, endA)), ...diffLines('insert', b.slice(start, endB))]
      : changed),
    ...diffLines('equal', a.slice(endA)),
  ];
}

/**
 * 変わった行の数が最も少ない差分。探す手間が DIFF_WORK_LIMIT を超えたら null。
 * 編集の回数 d ごとに、斜めの線 k（= 前の本文の位置 - あとの本文の位置）で届いたいちばん先の位置を記録し、終わりから逆にたどる。
 * 同じ先まで届くなら行を消して来た方を選ぶので、ひとまとまりの変更では消した行が先に並ぶ
 */
function shortestEdit(a: string[], b: string[]): DiffLine[] | null {
  const n = a.length;
  const m = b.length;
  // 行を番号に置き換えて、文字列を比べ直さずに済ませる
  const ids = new Map<string, number>();
  const idOf = (line: string) => {
    let id = ids.get(line);
    if (id === undefined) {
      id = ids.size;
      ids.set(line, id);
    }
    return id;
  };
  const x = Int32Array.from(a, idOf);
  const y = Int32Array.from(b, idOf);
  const offset = n + m + 1;
  /** 斜めの線 k で届いたいちばん先の、前の本文の位置（v[offset + k]） */
  const v = new Int32Array(2 * offset + 1);
  /** trace[d] は、編集 d 回で届いた位置。k = -d, -d + 2, …, d の順 */
  const trace: Int32Array[] = [];
  const at = (k: number) => v[offset + k] ?? 0;
  let work = 0;
  for (let d = 0; d <= n + m; d++) {
    const reached = new Int32Array(d + 1);
    trace.push(reached);
    for (let k = -d; k <= d; k += 2) {
      // あとの本文の行を足して（下へ）来るか、前の本文の行を消して（右へ）来るか
      const from = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? at(k + 1) : at(k - 1) + 1;
      let i = from;
      while (i < n && i - k < m && x[i] === y[i - k]) i++;
      work += 1 + i - from;
      v[offset + k] = i;
      reached[(k + d) >> 1] = i;
      if (i >= n && i - k >= m) return backtrack(a, b, trace);
      if (work > DIFF_WORK_LIMIT) return null;
    }
  }
  throw new Error('差分の探索が終わりませんでした');
}

/** 終わりから編集をたどり直して、差分の行を前から順に返す */
function backtrack(a: string[], b: string[], trace: Int32Array[]): DiffLine[] {
  const reversed: DiffLine[] = [];
  let i = a.length;
  let j = b.length;
  for (let d = trace.length - 1; d > 0; d--) {
    const k = i - j;
    const previous = trace[d - 1] ?? new Int32Array();
    const reachedAt = (kk: number) => previous[(kk + d - 1) >> 1] ?? 0;
    const inserted = k === -d || (k !== d && reachedAt(k - 1) < reachedAt(k + 1));
    const snakeStart = inserted ? reachedAt(k + 1) : reachedAt(k - 1) + 1;
    for (; i > snakeStart; i--, j--) reversed.push({ op: 'equal', text: a[i - 1] ?? '' });
    if (inserted) reversed.push({ op: 'insert', text: b[--j] ?? '' });
    else reversed.push({ op: 'delete', text: a[--i] ?? '' });
  }
  for (; i > 0; i--) reversed.push({ op: 'equal', text: a[i - 1] ?? '' });
  return reversed.reverse();
}

/** フィードの項目の種類。new は新たに公開されたノート、update は大きく更新されたノート（足した行と書き換えた行の文字数で決める） */
export type FeedKind = 'new' | 'update';

/**
 * 公開をフィードに流すか、流すならどの種類か。流さなければ null。
 * 初めての公開は本文の文字数で決め、間隔は問わない（new）。2 回目からは前に公開した版からの追加で決め、同じノートは間隔をあける（update）。
 * AI の公開も流す（画面では「AI」の印を付ける）
 */
export function feedKindOf(
  input: PublicationDiff,
  settings: RevisionSettings = defaultRevisionSettings,
): FeedKind | null {
  if (input.previousBody === null) {
    return countChars(input.body) >= settings.newNoteMinChars ? 'new' : null;
  }
  if (
    input.lastFeedAt !== null &&
    input.now.getTime() - input.lastFeedAt.getTime() < settings.feedCooldownMs
  ) {
    return null;
  }
  const { added } = diffStats(input.previousBody, input.body);
  const base = Math.max(countChars(input.previousBody), 1);
  return added >= settings.updateMinAddedChars || added / base >= settings.updateMinRatio
    ? 'update'
    : null;
}

/** 草（貢献）に数えるか。AI の版は数えない */
export function countsAsContribution(authorType: AuthorType): boolean {
  return authorType === 'human';
}
