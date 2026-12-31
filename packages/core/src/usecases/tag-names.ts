import type { Viewer } from '../domain/note.js';
import { mergeTagNames, type Tag, type TagKey, type TagNameCount } from '../domain/tag.js';
import type { NoteRepository } from '../ports/index.js';

/** タグを集めて見せる表記を決めるのに使う接続口 */
export interface TagNameDeps {
  notes: Pick<NoteRepository, 'countTags'>;
}

/**
 * タグを集めて見せる表記。viewer の一覧に並ぶ公開済みのノートでいちばん多いもの（mergeTagNames）で、ノートを離れてタグを集めて見せるところは
 * これを通し、同じタグを 1 つの表記で見せる。公開ノートだけを使う「あなたとの接点」（commonGround）は、公開でないノートの表記が出ないよう、通さない。ノートに付いたタグとして見せるときは、付けた人の表記のまま出すので使わない。
 * どのノートにも付いていないタグ（まだノートのないタグのフォローなど）は入らない
 */
async function sharedNames(
  { notes }: TagNameDeps,
  viewer: Pick<Viewer, 'userId'>,
  keys: readonly TagKey[],
): Promise<Map<TagKey, string>> {
  if (keys.length === 0) return new Map();
  return namesOf(await notes.countTags({ readableBy: viewer.userId, keys: [...new Set(keys)] }));
}

/**
 * viewer の一覧に並ぶノートのすべてのタグの、集めて見せる表記（sharedNames）。
 * タグをまとめて集計するときに使う。鍵が決まるのを待たずに集計と並べて読め、鍵が多ければ、鍵で絞るより速い
 */
export const allSharedNames = async (
  { notes }: TagNameDeps,
  viewer: Pick<Viewer, 'userId'>,
): Promise<Map<TagKey, string>> => namesOf(await notes.countTags({ readableBy: viewer.userId }));

const namesOf = (counts: readonly TagNameCount[]): Map<TagKey, string> =>
  new Map(mergeTagNames(counts).map(({ key, name }) => [key, name]));

/** tags の表記を、集めて見せるもの（sharedNames）にする。どのノートにも付いていなければ、渡された表記のまま */
export async function withSharedNames<T extends Tag>(
  deps: TagNameDeps,
  viewer: Pick<Viewer, 'userId'>,
  tags: readonly T[],
): Promise<T[]> {
  const names = await sharedNames(
    deps,
    viewer,
    tags.map((tag) => tag.key),
  );
  return tags.map((tag) => ({ ...tag, name: names.get(tag.key) ?? tag.name }));
}
