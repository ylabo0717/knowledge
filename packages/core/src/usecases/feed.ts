import type { DomainEvent } from '../domain/event.js';
import type { AuthorType, NoteSummary, Viewer } from '../domain/note.js';
import type { FeedKind } from '../domain/revision.js';
import type {
  FeedCursor,
  FeedRepository,
  Muted,
  NoteRepository,
  RevisionHead,
} from '../ports/index.js';
import { isMuted } from './follows.js';

/** フィードの操作が使う接続口。ノートの見出しは、ノートのモジュールの公開している口（NoteRepository）から読む */
export interface FeedDeps {
  feed: FeedRepository;
  notes: NoteRepository;
}

/**
 * 公開か、公開範囲の変更のイベントを受けて、フィードに流すものなら項目を足す。
 * 流すかと種類はノートのモジュールが書き込むときに決めて、イベントに載せている。項目はイベントの中身だけで作り、ノートは読まない。
 * 同じ版の項目は 1 件にするので、同じイベントを何度受け取っても同じ結果になる
 */
export async function addToFeed(
  deps: Pick<FeedDeps, 'feed'>,
  event: Extract<DomainEvent, { type: 'note.published' | 'note.visibility_changed' }>,
): Promise<void> {
  const { noteId } = event;
  if (event.type === 'note.published') {
    const { revisionId, feed: kind, authorType, firstPost } = event;
    if (kind === null) return;
    const at = new Date(event.at);
    await deps.feed.add({ revisionId, noteId, kind, authorType, firstPost, at });
  } else if (event.feed !== undefined) {
    const at = new Date(event.feed.at);
    await deps.feed.add({ ...event.feed, noteId, firstPost: false, at });
  }
}

/**
 * 一覧に並ぶノート note の、版 head を公開した項目を userId の人に見せるか。フィードとフォロー中の新着が使う。
 * 持ち主のほかの人（共同編集者も）には、見せていない版があることを知らせない。公開ノートなら見せた版の項目だけを、
 * 指定した人だけのノートなら、選ぶ前に公開した版かもしれないので公開中の版の項目だけを見せる
 */
export function isFeedRevisionShownTo(
  note: NoteSummary,
  head: RevisionHead,
  userId: string,
): boolean {
  if (note.owner.id === userId) return true;
  return note.visibility === 'restricted' ? head.number === note.revision : head.shared;
}

/** フィードの 1 件 */
export interface NoteFeedItem {
  /** ノートのいまの見出し */
  note: NoteSummary;
  kind: FeedKind;
  /** 公開した版の番号。同じノートが何度か流れたとき、どの版の公開かを見分ける。いまの公開中の版は note.revision */
  revision: number;
  /**
   * 公開した版の本文の書き出し。公開した版がいまも公開中の版のときだけ添え、そのあと公開し直したノートの前の項目には、
   * いまの版の書き出しを添えない（項目の版といまの内容を取り違えさせない）。書き出しを作る前に公開した版も null
   */
  excerpt: string | null;
  /** 公開した版を書いたのが人か AI か。AI なら画面は「AI」の印を付ける */
  authorType: AuthorType;
  /** 書いた人が初めてほかの人に見せたノートの公開か。画面は「はじめての投稿」の印を付ける */
  firstPost: boolean;
  /** 公開した時刻。フィードは届いた順に並ぶので、時刻の順とは限らない */
  at: Date;
  /** フィードに届いた順の番号。フィードはこの大きい順に並び、あとから届いた項目ほど大きい */
  seq: number;
}

export interface NoteFeedPage {
  items: NoteFeedItem[];
  /** 続きがあれば、このページの最後の項目の位置。なければ null */
  next: FeedCursor | null;
}

/**
 * フィード（GET /feed）。新たに公開されたノートと大きく更新されたノートを、フィードに届いた新しい順に返す。
 * 項目は公開した時点のものなので、見せるかはここでノートのいまの状態で確かめる。返すのは一覧（listNotes）に並ぶノートと同じで、
 * 公開ノート・viewer 本人の非公開ノート・viewer が読める人に指定されたノート。ゴミ箱のノートと、管理者でも他人の非公開ノートは除く（isListedFor）。
 * ほかの人に見せていない版の項目は、持ち主のほかには返さない（isFeedRevisionShownTo）。
 * 見出しと書き出しは公開中の版のもの（下書きの題や本文は混ぜない）。
 * muted を渡すと、それに当たる、ほかの人のノートも除く（isMuted）。
 * そのため、続きがあっても limit 件より少なく返すことがある
 */
export async function listFeed(
  deps: FeedDeps,
  viewer: Viewer,
  { muted, ...query }: { after?: FeedCursor; muted?: Muted; limit: number },
): Promise<NoteFeedPage> {
  const page = await deps.feed.list(query);
  const [previews, heads] = await Promise.all([
    deps.notes.findLinkPreviews([...new Set(page.items.map((i) => i.noteId))], viewer.userId),
    deps.notes.findRevisionHeads(page.items.map((i) => i.revisionId)),
  ]);
  const byId = new Map(previews.map((p) => [p.note.id, p]));
  return {
    items: page.items.flatMap(({ noteId, revisionId, kind, authorType, firstPost, at, seq }) => {
      const preview = byId.get(noteId);
      const head = heads.get(revisionId);
      if (preview === undefined || head === undefined) return [];
      const { note } = preview;
      if (muted !== undefined && isMuted(note, viewer, muted)) return [];
      if (!isFeedRevisionShownTo(note, head, viewer.userId)) return [];
      const excerpt = head.number === note.revision ? preview.excerpt : null;
      return [{ note, kind, revision: head.number, excerpt, authorType, firstPost, at, seq }];
    }),
    next: page.next,
  };
}
