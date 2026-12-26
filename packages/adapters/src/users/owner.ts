import type { NoteOwner } from '@knowledge/core';
import { schema } from '@knowledge/db';

const { users } = schema;

/** 書いた人・作った人を読む列。すべてのモジュールが参照する users を結合して読む */
export const ownerColumns = {
  id: users.id,
  handle: users.handle,
  displayName: users.displayName,
  status: users.status,
};

/** ownerColumns で読んだ行 */
export type OwnerRow = Omit<NoteOwner, 'disabled'> & {
  status: (typeof users.status.enumValues)[number];
};

export const toOwner = ({ status, ...owner }: OwnerRow): NoteOwner => ({
  ...owner,
  disabled: status === 'disabled',
});
