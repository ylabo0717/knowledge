import type { NoteOwner } from '../domain/note.js';
import type { User, UserRepository } from '../ports/index.js';

export const personOf = ({ id, handle, displayName, disabled }: User): NoteOwner => ({
  id,
  handle,
  displayName,
  disabled,
});

/** 見せる人を ID で引く。いない人は入れない */
export async function findPeople(
  users: Pick<UserRepository, 'findById'>,
  ids: Iterable<string>,
): Promise<Map<string, NoteOwner>> {
  const found = await Promise.all([...new Set(ids)].map((id) => users.findById(id)));
  return new Map(found.flatMap((user) => (user === null ? [] : [[user.id, personOf(user)]])));
}
