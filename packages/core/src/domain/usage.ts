/**
 * 利用の記録（usage_events）。計測のモジュールのもの。
 * 使いにくいところを見つけて直すために、人の行動を 1 件 1 行で残す。残し方は管理者が決める（UsageRecordSettings）
 */

import type { ApiEntry } from './view.js';

/** 記事を開いた入口。どこから記事にたどり着いているかを数える。weekly は前にトップにあった「今週のノート」で、残っている記録を読むために置く */
export type UsageEntrance =
  | 'search'
  | 'header_search'
  | 'updates'
  | 'unread'
  | 'feed'
  | 'following'
  | 'weekly'
  | 'tag'
  | 'user'
  | 'note'
  | 'bookmarks'
  | 'mine'
  | 'notifications'
  | 'other_page'
  | 'outside';

/** 検索した場所。page は検索のページ、header はヘッダーの検索、token は API・MCP */
export type SearchPlace = 'page' | 'header' | 'token';

/** 行動の中身 */
export type UsageAction =
  | {
      kind: 'search';
      /** 検索した言葉。秘密情報が入っているか、調べきれなければ null で、言葉は残さない */
      q: string | null;
      place: SearchPlace;
      /** 先頭のページに出た件数 */
      results: number;
    }
  | {
      kind: 'search_open';
      /** 結果を出した検索（kind が search の記録）の ID */
      searchId: string;
      noteId: string;
      /** 先頭のページで上から何番目か（1 から）。続きのページで開いたときは null */
      rank: number | null;
    }
  | {
      kind: 'note_open';
      noteId: string;
      from: UsageEntrance;
      /** 見ていた秒数。画面が数え、離れるたびに大きい値を送り直す */
      seconds: number;
    }
  | { kind: 'publish_check'; noteId: string }
  | {
      /** 操作を進められなかった */
      kind: 'stumble';
      /** 断られた API の操作の名前（notes.publish など）。画面が止めたことなら null */
      operation: string | null;
      code: string;
    };

/** 行動の経路。画面（ログインのセッション）は web、トークンなら API の入口 */
export type UsageChannel = 'web' | ApiEntry;

/** 1 件の行動 */
export type UsageEvent = {
  /** 画面が送る記録では、画面が作る。同じ ID を送り直しても 1 件のまま */
  id: string;
  /** 行動した人。ログインの前なら null */
  userId: string | null;
  channel: UsageChannel;
  /** 行動した日。Asia/Tokyo の暦の日（YYYY-MM-DD） */
  day: string;
} & UsageAction;
