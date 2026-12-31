/**
 * ノートの閲覧の記録（note_views）。計測のモジュールのもの。
 */

import { isPublic, type NoteAccessInfo, type Viewer } from './note.js';

/** API の入口。REST（/api/v1）は api、MCP（/mcp）は mcp。トークンでの取得は、この入口を経路として記録する */
export type ApiEntry = 'api' | 'mcp';

/** 閲覧の経路。画面の閲覧はログインのセッションなのでトークンを持たず、API・MCP の取得は使ったトークンを持つ */
export type ViewChannel = { channel: 'web' } | { channel: ApiEntry; tokenId: string };

/** 1 件の閲覧。ノート・閲覧者・日・経路の組で 1 つだけ記録し、画面で読み返した分はその記録の回数に足す */
export type NoteView = {
  noteId: string;
  /** ノートの持ち主。引き継いだら、いまの持ち主に直す。人ごとの読者数を、ノートのモジュールを読まずに数えるために持つ */
  ownerId: string;
  viewerId: string;
  /** 読んだ日。Asia/Tokyo の暦の日（YYYY-MM-DD） */
  day: string;
} & ViewChannel;

/** 日本時間と UTC の差。日本には夏時間がないので、いつも 9 時間 */
const TOKYO_OFFSET_MS = 9 * 60 * 60 * 1000;

/** at が Asia/Tokyo で何日か（YYYY-MM-DD）。ユニーク読者は、この日ごとに数える */
export function tokyoDay(at: Date): string {
  return new Date(at.getTime() + TOKYO_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * viewer がノートを読んだことを、閲覧として数えるか。ゴミ箱にない公開ノートを、持ち主のほかの人が読んだときだけ。
 * 指定した人だけのノートは、読める人が少なく、数から誰が読んだかが持ち主に分かるので数えない。
 * 本人の閲覧と、管理者が他人の非公開ノートを読んだときは数えない
 */
export function countsAsView(note: NoteAccessInfo, viewer: Viewer): boolean {
  return isPublic(note) && note.ownerId !== viewer.userId;
}
