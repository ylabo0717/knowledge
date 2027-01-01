import { countUnread, markAllRead, undoReadAll } from '@knowledge/core';
import { requireSession, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';

/** 未読のノートの数（GET /me/unread-count） */
export const unreadCountRouter = (deps: AppDeps) =>
  os.me.unreadCount
    .use(signedIn(deps))
    .use(requireSession)
    .handler(async ({ context, input }) => ({
      count: await countUnread(deps, context.viewer, {
        excludeAiGenerated: input.aiGenerated === 'hide',
      }),
    }));

/** 未読をまとめて既読にする・戻す（PUT / DELETE /me/read-batches/{batchId}） */
export const readBatchesRouter = (deps: AppDeps) => ({
  create: os.me.readBatches.create
    .use(signedIn(deps))
    .use(requireSession)
    .handler(async ({ context, input }) => ({
      count: await markAllRead(deps, context.viewer, {
        batchId: input.batchId,
        openedAt: new Date(input.openedAt),
        excludeAiGenerated: input.aiGenerated === 'hide',
      }),
    })),
  delete: os.me.readBatches.delete
    .use(signedIn(deps))
    .use(requireSession)
    .handler(({ context, input }) => undoReadAll(deps, context.viewer, input.batchId)),
});
