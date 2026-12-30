import { schema } from '@knowledge/db';
import { and, eq, isNotNull, isNull, or, sql } from 'drizzle-orm';

const { notes, noteReaders, noteCoEditors } = schema;

/** 持ち主が指定した人（読める人か共同編集者）に userId の人が入っているか */
export const includesUser = (table: typeof noteReaders | typeof noteCoEditors, userId: string) =>
  sql`exists (select 1 from ${table} where ${table.noteId} = ${notes.id} and ${table.userId} = ${userId})`;

/** 一覧や検索で userId の人に並べるノートか。isListedFor と同じ判定 */
export const listedFor = (userId: string) => listedForUsing(userId, includesUser);

export const listedForUsing = (userId: string, assigned: typeof includesUser) =>
  and(
    isNull(notes.deletedAt),
    or(
      eq(notes.ownerId, userId),
      and(
        isNotNull(notes.publishedRevisionId),
        or(
          eq(notes.visibility, 'public'),
          and(
            eq(notes.visibility, 'restricted'),
            or(assigned(noteReaders, userId), assigned(noteCoEditors, userId)),
          ),
        ),
      ),
    ),
  );
