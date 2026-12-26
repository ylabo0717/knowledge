import type { NoteSummary } from '../domain/note.js';
import { mergeTagNames, type TagKey, tagKey, tagKeyText } from '../domain/tag.js';
import type { CommentRepository, NoteRef, NoteRepository, User } from '../ports/index.js';

/** 接点を探す接続口。ノートとコメントは、それぞれのモジュールの公開している口で読む */
export interface CommonGroundDeps {
  notes: NoteRepository;
  comments: CommentRepository;
}

/** 自分（me）とその人（them）の接点の 1 つ。by は、コメントした・リンクしたのがどちらか */
export type CommonGroundItem =
  | { kind: 'comment'; by: 'me' | 'them'; note: NoteRef }
  | { kind: 'link'; by: 'me' | 'them'; from: NoteRef; to: NoteRef }
  | { kind: 'interests'; interests: string[] }
  | { kind: 'tag'; tag: string; mine: NoteRef; theirs: NoteRef };

/**
 * 人のページの「あなたとの接点」（GET /users/{handle}/common-ground）。やり取りのあったもの（コメント、リンク）から先に並べる。
 * 使うのは公開範囲が公開のノートと、本人が書いた最近の興味だけ。人に見せながら開くこともある画面なので、自分だけのノートや、指定した人だけのノートがあることを伝えない
 */
export async function commonGround(
  { notes, comments }: CommonGroundDeps,
  me: User,
  them: User,
  { maxTags, maxCommentedNotes }: { maxTags: number; maxCommentedNotes: number },
): Promise<CommonGroundItem[]> {
  if (me.id === them.id || them.disabled) return [];

  /** from が最近コメントした maxCommentedNotes 件のうち、to の公開ノートでいちばん新しいもの */
  const commented = async (from: User, to: User) => {
    const ids = await comments.noteIdsCommentedBy(from.id, maxCommentedNotes);
    const found = ids.length === 0 ? [] : await notes.findSummaries(ids, from.id);
    const theirs = new Map(
      found.filter((n) => n.owner.id === to.id && n.visibility === 'public').map((n) => [n.id, n]),
    );
    return ids.flatMap((id) => theirs.get(id) ?? [])[0];
  };

  /** owner の公開ノートのタグの、表記ごとの数。相手（reader）として読むのは、本人だけに並ぶ、まだ公開していないノートを除くため */
  const tagsOf = (owner: User, reader: User) =>
    notes.countTags({ readableBy: reader.id, author: owner.handle, publicOnly: true });

  /** owner の公開ノートのうち、tag の付いたいちばん新しいもの */
  const newest = async (owner: User, tag: TagKey) => {
    const page = await notes.list({
      readableBy: me.id,
      publishedOnly: true,
      publicOnly: true,
      ownerHandle: owner.handle,
      tag,
      limit: 1,
    });
    return page.notes[0];
  };

  const sharedTags = async (): Promise<CommonGroundItem[]> => {
    const [mine, theirs] = await Promise.all([tagsOf(me, them), tagsOf(them, me)]);
    const theirCounts = new Map(mergeTagNames(theirs).map((t) => [t.key, t.count]));
    // 表記も 2 人の公開ノートから選ぶ。sharedNames は公開でないノートも数えるので使わない
    const names = new Map(mergeTagNames([...mine, ...theirs]).map(({ key, name }) => [key, name]));
    const shared = mergeTagNames(mine)
      .flatMap(({ count, ...tag }) => {
        const other = theirCounts.get(tag.key);
        return other === undefined ? [] : [{ ...tag, both: Math.min(count, other) }];
      })
      .toSorted((a, b) => b.both - a.both || (tagKeyText(a.key) < tagKeyText(b.key) ? -1 : 1))
      .slice(0, maxTags);
    const pairs = await Promise.all(
      shared.map(async ({ key, name }) => {
        const [mine, theirs] = await Promise.all([newest(me, key), newest(them, key)]);
        return { name: names.get(key) ?? name, mine, theirs };
      }),
    );
    return pairs.flatMap(({ name, mine, theirs }): CommonGroundItem[] =>
      // 数えてから読むまでに非公開にされたら、そのタグは出さない
      mine && theirs
        ? [
            {
              kind: 'tag',
              tag: name,
              mine: toRef(mine),
              theirs: toRef(theirs),
            },
          ]
        : [],
    );
  };

  const [myComment, theirComment, myLink, theirLink, tags] = await Promise.all([
    commented(me, them),
    commented(them, me),
    notes.latestPublicLink(me.id, them.id),
    notes.latestPublicLink(them.id, me.id),
    sharedTags(),
  ]);
  const mine = new Set(me.introduction.interests.map(tagKey));
  const interests = them.introduction.interests.filter((one) => mine.has(tagKey(one)));
  return [
    ...(theirComment ? [{ kind: 'comment', by: 'them', note: toRef(theirComment) } as const] : []),
    ...(myComment ? [{ kind: 'comment', by: 'me', note: toRef(myComment) } as const] : []),
    ...(theirLink ? [{ kind: 'link', by: 'them', ...theirLink } as const] : []),
    ...(myLink ? [{ kind: 'link', by: 'me', ...myLink } as const] : []),
    ...(interests.length > 0 ? [{ kind: 'interests', interests } as const] : []),
    ...tags,
  ];
}

const toRef = ({ id, title }: NoteSummary): NoteRef => ({ id, title });
