/**
 * ノートどうしの、種類のある関係（例外・補足・前提・対策）。書き手が確かめて付けたもので、本文のリンクや、文字から見つけた候補とは分ける。
 * 本文には書かず、タグと同じくノートに付ける。下書きに付け、公開すると公開中の版のものとしてほかの人に見える。
 * 新旧の関係は、ノートの status と successorId が正本なので、ここでは扱わない
 */

/**
 * 関係を付けたノート（起点）から、相手のノートへの関係の種類。逆向きに読むときも、同じ記録を使う。
 * exception_to: 起点は、条件（condition）のときの、相手の例外（「push 済みの変更を取り消す」→「直前のコミットを取り消す」）。
 * supplements: 起点は、相手の補足（「サンプルコードで学ぶ配列の操作」→「JavaScript 入門」）。
 * depends_on: 起点には、相手が前提として要る（「サンプルアプリを動かす」→「開発環境を準備する」）。
 * resolves: 起点は、相手に書いた問題への対策（「ポートの競合を解消する」→「開発サーバーが起動しない」）
 */
export type RelationKind = 'exception_to' | 'supplements' | 'depends_on' | 'resolves';

/** 関係の根拠があるところ */
export interface RelationPlace {
  /** 節の見出しのアンカー。最初の見出しより前なら null */
  heading: string | null;
  /** 節にある文。記法の記号を外し、続く空白を 1 つにしたもの */
  evidence: string;
}

/** 関係の中身。相手の題や公開範囲は変わるので持たず、読むときに確かめる */
export interface RelationContent {
  kind: RelationKind;
  /** この関係が当てはまる条件。exception_to には必ずあり、ほかは条件がなければ null */
  condition: string | null;
  /** 起点のノートの根拠。版は、この関係が付いている下書きか版そのもの */
  source: RelationPlace;
  /** 相手のノートの根拠。revision は、付けた人が確かめた公開中の版 */
  target: RelationPlace & { noteId: string; revision: number };
}

/** ノートに付けた関係 */
export interface NoteRelation extends RelationContent {
  /** 外すときに指す ID。版に写しても変わらない */
  id: string;
}

/** 1 つのノートに付けられる関係の数。読むたびに相手の本文と照らすので、多すぎると遅くなる */
export const NOTE_RELATIONS_MAX = 20;

const samePlace = (a: RelationPlace, b: RelationPlace) =>
  a.heading === b.heading && a.evidence === b.evidence;

/** 並びも含めて同じ関係が付いているか */
export const sameRelations = (a: readonly NoteRelation[], b: readonly NoteRelation[]): boolean =>
  a.length === b.length &&
  a.every((x, i) => {
    const y = b[i];
    return (
      y !== undefined &&
      x.id === y.id &&
      x.kind === y.kind &&
      x.condition === y.condition &&
      x.target.noteId === y.target.noteId &&
      x.target.revision === y.target.revision &&
      samePlace(x.source, y.source) &&
      samePlace(x.target, y.target)
    );
  });

/** 同じ関係を二重に付けていないかを比べる鍵。根拠の文だけを変えても、同じ節どうしの同じ種類の関係は 1 つ */
export const relationKey = ({ kind, condition, source, target }: RelationContent) =>
  JSON.stringify([kind, condition, source.heading, target.noteId, target.heading]);
