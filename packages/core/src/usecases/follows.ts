import type { NoteSummary, Viewer } from '../domain/note.js';
import { tagKey, tagOf } from '../domain/tag.js';
import type {
  Clock,
  FollowRepository,
  Follows,
  Muted,
  NoteCursor,
  NoteListQuery,
  NoteRepository,
  UserRepository,
} from '../ports/index.js';
import { getNote } from './notes.js';
import { withSharedNames } from './tag-names.js';

/**
 * フォローの操作が使う接続口。フォローは本人だけのもので、だれにフォローされているかは読まない
 * （ランキングや著者への通知に使わない）
 */
export interface FollowDeps {
  follows: FollowRepository;
  users: UserRepository;
  notes: NoteRepository;
  clock: Clock;
}

/**
 * タグをフォローする（following が true）かやめる（false）（PUT / DELETE /tags/{tag}/follow）。
 * タグは大文字と小文字などの表記の違いを区別せず、送られた表記も覚えておく（だれのノートにもないタグを見せる表記）。
 * まだノートのないタグもフォローできる（タグがあるかを確かめると、ほかの人の非公開ノートのタグがあるかを明かすことになるため）。
 * 何度送っても同じ結果になる
 */
export async function followTag(
  deps: Pick<FollowDeps, 'follows' | 'clock'>,
  viewer: Viewer,
  tag: string,
  following: boolean,
): Promise<{ following: boolean }> {
  const target = { kind: 'tag', tag: tagOf(tag) } as const;
  if (following) await deps.follows.add(viewer.userId, target, deps.clock.now());
  else await deps.follows.remove(viewer.userId, target);
  return { following };
}

/**
 * タグをミュートする（muted が true）かやめる（false）（PUT / DELETE /tags/{tag}/mute）。フォローしているタグなら、フォローをやめてミュートにする
 * （1 つのタグはどちらか一方だけ）。表記の扱いと、まだノートのないタグの扱いは followTag と同じ。何度送っても同じ結果になる
 */
export async function muteTag(
  deps: Pick<FollowDeps, 'follows' | 'clock'>,
  viewer: Viewer,
  tag: string,
  muted: boolean,
): Promise<{ muted: boolean }> {
  const target = { kind: 'mutedTag', tag: tagOf(tag) } as const;
  if (muted) await deps.follows.add(viewer.userId, target, deps.clock.now());
  else await deps.follows.remove(viewer.userId, target);
  return { muted };
}

/** follows のうち、ノートの一覧から除くもの。ミュートしたあとに無効になった人のノートも、除いたままにする */
export const mutedOf = ({ mutedTags, mutedAuthors, mutedNotes }: Follows): Muted => ({
  tags: mutedTags.map((t) => t.key),
  authorIds: mutedAuthors.map((a) => a.author.id),
  noteIds: mutedNotes.map((n) => n.noteId),
});

/**
 * noteIds のうち、userId の人のものではないノートの ID。自分のノートはミュートできない（muteNote）ので、読者のときにミュートしたまま引き継いだ
 * ノートも、ミュートしていないものとして扱う。ミュートは消さずに残すので、持ち主でなくなればまた効く
 */
async function notOwn(
  { notes }: Pick<FollowDeps, 'notes'>,
  userId: string,
  noteIds: string[],
): Promise<string[]> {
  if (noteIds.length === 0) return [];
  const own = new Set(
    (await notes.findSummaries(noteIds, userId))
      .filter(({ owner }) => owner.id === userId)
      .map(({ id }) => id),
  );
  return noteIds.filter((id) => !own.has(id));
}

/** follows のうち、viewer への通知から除くノート */
export const mutedNotesOf = (
  deps: Pick<FollowDeps, 'notes'>,
  { userId }: Pick<Viewer, 'userId'>,
  follows: Follows,
): Promise<string[]> => notOwn(deps, userId, mutedOf(follows).noteIds);

/** userId の人が、ほかの人のノート noteId をミュートしているか。書いた人やタグのミュートは見ない */
export async function mutesNote(
  deps: Pick<FollowDeps, 'notes'> & { follows: Pick<FollowRepository, 'mutesNote'> },
  userId: string,
  noteId: string,
): Promise<boolean> {
  if (!(await deps.follows.mutesNote(userId, noteId))) return false;
  return (await notOwn(deps, userId, [noteId])).length > 0;
}

/** viewer がミュートしているもの。トップの一覧（listNotes・listFeed の muted）に渡す */
export async function listMuted(deps: Pick<FollowDeps, 'follows'>, viewer: Viewer): Promise<Muted> {
  return mutedOf(await deps.follows.list(viewer.userId));
}

/** ミュートしたノートか、ミュートした人かタグに当たる、viewer 以外の人のノートか。自分のノートは、ミュートしたタグが付いていても隠さない */
export function isMuted(
  note: Pick<NoteSummary, 'id' | 'owner' | 'tags'>,
  viewer: Pick<Viewer, 'userId'>,
  muted: Muted,
): boolean {
  return (
    note.owner.id !== viewer.userId &&
    (muted.noteIds.includes(note.id) ||
      muted.authorIds.includes(note.owner.id) ||
      note.tags.some((name) => muted.tags.includes(tagKey(name))))
  );
}

/**
 * ユーザー名の人をフォローする（following が true）かやめる（false）（PUT / DELETE /users/{handle}/follow）。人は ID で覚えるので、
 * 表示名を変えてもフォローは続く。いない人は not_found。自分と無効になった人はフォローできず not_allowed（無効になった人は書いた人の候補にも
 * 出さない）。やめるのはだれでもできる（フォローしたあとに無効になった人も外せるように）。何度送っても同じ結果になる
 */
export async function followAuthor(
  deps: Pick<FollowDeps, 'follows' | 'users' | 'clock'>,
  viewer: Viewer,
  handle: string,
  following: boolean,
): Promise<{ following: boolean } | 'not_found' | 'not_allowed'> {
  const result = await setAuthor(deps, viewer, handle, 'author', following);
  return result === 'done' ? { following } : result;
}

/**
 * ユーザー名の人をミュートする（muted が true）かやめる（false）（PUT / DELETE /users/{handle}/mute）。フォローしている人なら、フォローをやめて
 * ミュートにする（1 人の相手はどちらか一方だけ）。いない人・自分・無効になった人の扱いは followAuthor と同じ。何度送っても同じ結果になる
 */
export async function muteAuthor(
  deps: Pick<FollowDeps, 'follows' | 'users' | 'clock'>,
  viewer: Viewer,
  handle: string,
  muted: boolean,
): Promise<{ muted: boolean } | 'not_found' | 'not_allowed'> {
  const result = await setAuthor(deps, viewer, handle, 'mutedAuthor', muted);
  return result === 'done' ? { muted } : result;
}

/** ユーザー名の人のフォロー（author）かミュート（mutedAuthor）を、する（on が true）かやめる */
async function setAuthor(
  deps: Pick<FollowDeps, 'follows' | 'users' | 'clock'>,
  viewer: Viewer,
  handle: string,
  kind: 'author' | 'mutedAuthor',
  on: boolean,
): Promise<'done' | 'not_found' | 'not_allowed'> {
  const user = await deps.users.findByHandle(handle);
  if (user === null) return 'not_found';
  const target = { kind, authorId: user.id };
  if (on) {
    if (user.id === viewer.userId || user.disabled) return 'not_allowed';
    await deps.follows.add(viewer.userId, target, deps.clock.now());
  } else await deps.follows.remove(viewer.userId, target);
  return 'done';
}

/**
 * ノートをミュートする（muted が true）かやめる（false）（PUT / DELETE /notes/{id}/mute）。書いた人やタグはミュートせず、そのノートだけをトップと通知から除く。
 * 読めないノート（getNote が null）は、やめるときも not_found。自分のノートはミュートできず not_allowed。何度送っても同じ結果になる
 */
export async function muteNote(
  deps: Pick<FollowDeps, 'follows' | 'notes' | 'clock'>,
  viewer: Viewer,
  id: string,
  muted: boolean,
): Promise<{ muted: boolean } | 'not_found' | 'not_allowed'> {
  const note = await getNote(deps, viewer, id);
  if (note === null) return 'not_found';
  const target = { kind: 'mutedNote', noteId: note.id } as const;
  if (muted) {
    if (note.owner.id === viewer.userId) return 'not_allowed';
    await deps.follows.add(viewer.userId, target, deps.clock.now());
  } else await deps.follows.remove(viewer.userId, target);
  return { muted };
}

/** 自分のフォローとミュート。ミュートしているノートは、いまの見出しで持つ */
export interface MyFollows extends Omit<Follows, 'mutedNotes'> {
  mutedNotes: { note: NoteSummary; at: Date }[];
}

/**
 * 自分のフォローとミュート（GET /me/follows）。人は読むときの名前と状態で返し、無効になった人もやめられるよう含める。
 * タグの表記は、viewer の一覧に並ぶ公開済みのノートでいちばん多いもので、だれのノートにもなければフォローしたときのもの（withSharedNames）。
 * ミュートしているノートは、いま読めないもの（非公開にされた、ゴミ箱にある）を、題を明かさないために除く。引き継いで自分のものになったもの（notOwn）も
 * 除く。どちらもミュートは残るので、公開に戻るか、持ち主でなくなればまた含む
 */
export async function listFollows(
  deps: Pick<FollowDeps, 'follows' | 'notes'>,
  viewer: Viewer,
): Promise<MyFollows> {
  const { tags, mutedTags, mutedNotes, ...follows } = await deps.follows.list(viewer.userId);
  const [named, summaries] = await Promise.all([
    withSharedNames(deps, viewer, [...tags, ...mutedTags]),
    deps.notes.findSummaries(
      mutedNotes.map((n) => n.noteId),
      viewer.userId,
    ),
  ]);
  const byId = new Map(summaries.map((s) => [s.id, s]));
  return {
    ...follows,
    tags: named.slice(0, tags.length),
    mutedTags: named.slice(tags.length),
    mutedNotes: mutedNotes.flatMap(({ noteId, at }) => {
      const note = byId.get(noteId);
      return note === undefined || note.owner.id === viewer.userId ? [] : [{ note, at }];
    }),
  };
}

/** フォロー中の一覧の 1 件 */
export interface FollowedNote {
  note: NoteSummary;
  /** 並べたわけ。author は書いた人をフォローしているか、tags はノートのタグのうちフォローしているもの（ノートに付いた表記のまま、ノートのタグの順） */
  reasons: { author: boolean; tags: string[] };
}

export interface FollowedNotePage {
  items: FollowedNote[];
  /** 続きがあれば、このページの最後のノートの位置。なければ null */
  next: NoteCursor | null;
}

/**
 * フォロー中の一覧（GET /me/follows/notes）。フォローした人のノートと、フォローしたタグが付いたノートを、一覧（listNotes）と同じ範囲・並び
 * （公開した日時の新しい順）で返す。短いメモも、フィードに流れなかった公開も含む。両方に当たるノートも 1 件。
 * フォローも、ノートを読めるかも、タグも読むたびにいまの状態で決めるので、やめたフォロー・外されたタグ・非公開にされたノート・ゴミ箱のノートは出ない。
 * ミュートしているタグが付いたノートはフォローした人のものでも、ミュートしている人のノートはフォローしたタグが付いていても、ミュートしているノートは
 * どちらに当たっても除く。
 * 無効になった人のフォローは残っていても当てない（タグで当たるノートは「すべての更新」と同じく出す）
 */
export async function listFollowedNotes(
  deps: Pick<FollowDeps, 'follows' | 'notes'>,
  viewer: Viewer,
  query: Pick<NoteListQuery, 'after' | 'excludeAiGenerated' | 'limit'>,
): Promise<FollowedNotePage> {
  const follows = await deps.follows.list(viewer.userId);
  const ownerIds = follows.authors.filter((f) => !f.author.disabled).map((f) => f.author.id);
  const tags = follows.tags.map((f) => f.key);
  if (ownerIds.length === 0 && tags.length === 0) return { items: [], next: null };
  const page = await deps.notes.list({
    readableBy: viewer.userId,
    followed: { ownerIds, tags },
    muted: mutedOf(follows),
    ...query,
  });
  const owners = new Set(ownerIds);
  const followedTags = new Set(tags);
  return {
    items: page.notes.map((note) => ({
      note,
      reasons: {
        author: owners.has(note.owner.id),
        tags: note.tags.filter((name) => followedTags.has(tagKey(name))),
      },
    })),
    next: page.next,
  };
}
