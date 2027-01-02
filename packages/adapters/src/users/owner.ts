import type { NoteOwner } from '@knowledge/core';
import { schema } from '@knowledge/db';

const { users } = schema;

/** 人を読む列。同じ読み出しで 2 人以上を結合するときは、別名を付けた users を渡す */
export const ownerColumnsOf = ({
  id,
  handle,
  displayName,
  status,
}: Pick<typeof users, 'id' | 'handle' | 'displayName' | 'status'>) => ({
  id,
  handle,
  displayName,
  status,
});

/** 書いた人・作った人を読む列。すべてのモジュールが参照する users を結合して読む */
export const ownerColumns = ownerColumnsOf(users);

/** ownerColumns で読んだ行 */
export type OwnerRow = Omit<NoteOwner, 'disabled'> & {
  status: (typeof users.status.enumValues)[number];
};

export const toOwner = ({ status, ...owner }: OwnerRow): NoteOwner => ({
  ...owner,
  disabled: status === 'disabled',
});
