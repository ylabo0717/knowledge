import type { NoteOwner, Viewer } from '../domain/note.js';
import { type Tag, type TagKey, type TagNameCount, tagOf } from '../domain/tag.js';
import type { FeedRepository, FollowRepository, Follows, NoteRepository } from '../ports/index.js';
import { isFeedRevisionShownTo } from './feed.js';
import { isMuted, mutedOf } from './follows.js';

export interface FollowNewsDeps {
  follows: FollowRepository;
  feed: FeedRepository;
  notes: NoteRepository;
}

/** フォロー中の新着のまとめ。最後に読んだあとに届いたものを 1 つにまとめる */
export interface FollowNews {
  /** ノートの数。同じノートが何度流れても 1 と数える */
  count: number;
  /** いちばん新しい公開の日時 */
  at: Date;
  /** まとめたうちでフィードにいちばんあとに届いた項目の番号。見た・読んだところとして送り返してもらう */
  seq: number;
  /** もう見たものだけか */
  seen: boolean;
  /** フォローしているタグごとのノートの数。多い順。1 つのノートが複数のタグや人に当たることもある */
  tags: TagNameCount[];
  /** フォローしている人ごとのノートの数。多い順 */
  authors: { author: NoteOwner; count: number }[];
}

/** 新着を探す、フィードの項目の数の上限。長く来なかった人でも、ベルの数を数えるたびに読む量を増やさない */
const NEWS_SCAN_MAX = 100;

/**
 * フォロー中の新着を、seq まで見た（seen）・読んだ（read）ことにする。位置は進むだけで戻せないので、フィードにまだない番号を
 * 受け取っても、いま届いているところで止める（これから届く新着まで消さない）
 */
export async function advanceFollowNews(
  deps: Pick<FollowNewsDeps, 'follows' | 'feed'>,
  viewer: Viewer,
  to: 'seen' | 'read',
  seq: number,
): Promise<void> {
  const newest = (await deps.feed.list({ limit: 1 })).items[0];
  if (newest === undefined) return;
  await deps.follows.advanceNews(viewer.userId, to, Math.min(seq, newest.seq));
}

/**
 * フォローしているタグと人の、まだ読んでいない新着。なければ null。フォローも、ノートを読めるかも、タグも、読むたびにいまの状態で決め、
 * 当たったノートを覚えておかない（フォロー中の一覧 listFollowedNotes と同じ）。フィードに流れたものだけを知らせ、
 * ほかの人に見せていない版の公開（isFeedRevisionShownTo）と、フォローする前の公開と、自分のノートと、ミュートしているノートと、ミュートしている人とタグのノートは除く。無効になった人のフォローは当てない。
 * タグの表記は当たったノートのもので、一覧に見せるときは withSharedNames を通す（ベルの数を数えるだけのときに読む量を増やさない）。
 * follows は、呼ぶ側が読んだ viewer のいまのフォローとミュート
 */
export async function findFollowNews(
  deps: FollowNewsDeps,
  viewer: Viewer,
  follows: Follows,
): Promise<FollowNews | null> {
  const tags = new Map(follows.tags.map((f) => [f.key, f.at]));
  const authors = new Map(
    follows.authors.filter((f) => !f.author.disabled).map((f) => [f.author.id, f.at]),
  );
  if (tags.size === 0 && authors.size === 0) return null;

  const muted = mutedOf(follows);
  const position = await deps.follows.newsPosition(viewer.userId);
  const { items } = await deps.feed.list({
    newerThan: { seq: position.read },
    limit: NEWS_SCAN_MAX,
  });
  if (items.length === 0) return null;
  const summaries = await deps.notes.findSummaries(
    [...new Set(items.map((i) => i.noteId))],
    viewer.userId,
  );
  const notes = new Map(summaries.map((n) => [n.id, n]));

  const candidates = items.flatMap((item) => {
    const note = notes.get(item.noteId);
    if (note === undefined || note.owner.id === viewer.userId) return [];
    if (isMuted(note, viewer, muted)) return [];
    const since = (followedAt: Date | undefined) =>
      followedAt !== undefined && followedAt <= item.at;
    const byTags = note.tags.map(tagOf).filter((tag) => since(tags.get(tag.key)));
    const byAuthor = since(authors.get(note.owner.id));
    return byTags.length > 0 || byAuthor ? [{ item, note, byTags, byAuthor }] : [];
  });
  if (candidates.length === 0) return null;
  const heads = await deps.notes.findRevisionHeads(candidates.map((c) => c.item.revisionId));
  const matched = candidates.filter(({ item, note }) => {
    const head = heads.get(item.revisionId);
    return head !== undefined && isFeedRevisionShownTo(note, head, viewer.userId);
  });
  const newest = matched[0];
  if (newest === undefined) return null;

  const tagNotes = new Map<TagKey, { tag: Tag; notes: Set<string> }>();
  const authorNotes = new Map<string, { author: NoteOwner; notes: Set<string> }>();
  for (const { note, byTags, byAuthor } of matched) {
    for (const tag of byTags) {
      const entry = tagNotes.get(tag.key) ?? { tag, notes: new Set() };
      entry.notes.add(note.id);
      tagNotes.set(tag.key, entry);
    }
    if (byAuthor) {
      const entry = authorNotes.get(note.owner.id) ?? { author: note.owner, notes: new Set() };
      entry.notes.add(note.id);
      authorNotes.set(note.owner.id, entry);
    }
  }
  return {
    count: new Set(matched.map((m) => m.note.id)).size,
    at: new Date(Math.max(...matched.map((m) => m.item.at.getTime()))),
    seq: newest.item.seq,
    seen: newest.item.seq <= position.seen,
    tags: [...tagNotes.values()]
      .map(({ tag, notes: ids }) => ({ ...tag, count: ids.size }))
      .toSorted((a, b) => b.count - a.count),
    authors: [...authorNotes.values()]
      .map(({ author, notes: ids }) => ({ author, count: ids.size }))
      .toSorted((a, b) => b.count - a.count),
  };
}
