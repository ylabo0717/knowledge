import { listChanges } from '@knowledge/core';
import { ORPCError } from '@orpc/server';
import { z } from 'zod';
import { requireScope, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';
import { cursorCodec } from './cursor.js';
import { baseSummaryOutput } from './notes.js';

/** /changes の cursor の中身（最後に読んだ変更の連番） */
const changesCursor = cursorCodec(z.object({ seq: z.number().int().nonnegative() }));

/** 外部連携向けの変更の一覧 */
export function changesRouter(deps: AppDeps) {
  return os.changes
    .use(signedIn(deps))
    .use(requireScope)
    .handler(async ({ context, input }) => {
      const after = input.cursor === undefined ? null : changesCursor.decode(input.cursor).seq;
      const page = await listChanges(deps, context.viewer, after, input.limit);
      if (page === null) {
        throw new ORPCError('BAD_REQUEST', {
          message:
            'cursor がいちばん新しい変更より先を指しています。サーバーがバックアップから戻されたので、cursor を付けずに最初から読み直してください',
        });
      }
      return {
        changes: page.changes.map((change) =>
          change.type === 'upsert'
            ? {
                type: change.type,
                noteId: change.noteId,
                at: change.at.toISOString(),
                note: baseSummaryOutput(change.note),
              }
            : { type: change.type, noteId: change.noteId, at: change.at.toISOString() },
        ),
        cursor: page.last === null ? null : changesCursor.encode({ seq: page.last }),
        hasMore: page.hasMore,
      };
    });
}
