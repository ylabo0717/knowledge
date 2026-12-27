import type { Book, IdempotencyKey } from '@knowledge/core';

/** メモリーに持つ本の行。作った人は ID だけを持ち、読むときに users から引く */
export type MemoryBookRow = Omit<Book, 'owner'> & {
  ownerId: string;
  idempotency: IdempotencyKey | null;
};
