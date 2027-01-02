import type { ChangeDesc, EditorState, Transaction, TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { BodyImage } from './body-images';
import type { PhotoDraft } from './image-output';
import { mapBodyImage } from './pending-images';
import type { Reconnect } from './reconnect';
import type { TableGrid, TableSource } from './table-grid';

/**
 * 本文に入るのを待っている添付の、送るファイル。name は画面に出す名前（同じ名前のファイルも見分けられる）、separator は、隣り合う添付の間に挟む文字、
 * reconnect は、いちばん新しい送信の、通信が戻るのを待つ見張り
 */
export interface WaitingFile {
  file: File;
  name: string;
  separator: string;
  /** 「画像を編集」で作った画像に添える、もとの画像と編集 */
  editing?: string | undefined;
  reconnect?: Reconnect;
}

interface Range {
  from: number;
  to: number;
}

/**
 * 開いている図・画像・表のダイアログと、まだ本文に入れていない内容（unsaved。何も変えていなければ null）。
 * 本文での場所（range と place）は、開いている間に添付が届くなどして本文が変わると動く
 */
export type OpenDialog =
  /** url は描き直すもとの図（/files/…）で、新しい図なら null。range は新しい図を入れる所で、本文を触っていなければ null（末尾） */
  | { kind: 'diagram'; url: string | null; range: Range | null; unsaved: string | null }
  | { kind: 'photo'; place: BodyImage; unsaved: PhotoDraft | null }
  | { kind: 'table'; source: TableSource; range: Range; unsaved: TableGrid | null };

/**
 * 本文のエディターの中身。ほかのページへ移るとエディター（view）は消えるので、消える前の状態（left）を残し、
 * 送っている途中の添付が離れたあとに届いても本文に入れる。描きかけの図などを失わないよう、開いているダイアログも残す。
 * また出たときは、ここから続ける
 */
export interface EditorBody {
  view: EditorView | null;
  left: EditorState | null;
  readonly waiting: Map<string, WaitingFile>;
  /** 送れなかった添付を送り直す。開き直した画面に結果を知らせられるよう、いちばん新しいエディターのものを使い、離れたあとも残す */
  resend: ((key: string) => void) | null;
  dialog: OpenDialog | null;
}

export const editorBody = (): EditorBody => ({
  view: null,
  left: null,
  waiting: new Map(),
  resend: null,
  dialog: null,
});

/** 図・画像・表のダイアログに、まだ本文に入れていない内容が残っているか */
export const hasUnsavedDialog = ({ dialog }: EditorBody): boolean =>
  dialog !== null && dialog.unsaved !== null;

const mapRange = ({ from, to }: Range, changes: ChangeDesc): Range => {
  const start = changes.mapPos(from, 1);
  return { from: start, to: Math.max(start, changes.mapPos(to, -1)) };
};

/** 本文が変わったので、開いているダイアログの本文での場所を合わせる */
export function mapDialog({ dialog }: EditorBody, changes: ChangeDesc): void {
  if (dialog === null) return;
  if (dialog.kind === 'photo') dialog.place = mapBodyImage(dialog.place, changes);
  else if (dialog.range !== null) dialog.range = mapRange(dialog.range, changes);
}

export const bodyState = (body: EditorBody): EditorState | null => body.view?.state ?? body.left;

/**
 * いまの状態から作った変更を、順に当てる（後の変更は、前の変更を当てた状態から作る）。エディターの updateListener は、すべて当てたあとに 1 度だけ動く。
 * 途中で動くと、途中の本文を入力として受け取ってしまう。エディターが出ていなければ残した状態に当て、最後の変更を返す（updateListener が動かないため）
 */
export function changeBody(
  body: EditorBody,
  ...changes: ((state: EditorState) => TransactionSpec | null)[]
): Transaction | null {
  let state = bodyState(body);
  if (state === null) return null;
  const applied: Transaction[] = [];
  for (const change of changes) {
    const spec = change(state);
    if (spec === null) continue;
    const transaction = state.update(spec);
    applied.push(transaction);
    state = transaction.state;
  }
  if (applied.length === 0) return null;
  if (body.view !== null) {
    body.view.dispatch(applied);
    return null;
  }
  body.left = state;
  for (const { changes } of applied) mapDialog(body, changes);
  return applied.at(-1) ?? null;
}
