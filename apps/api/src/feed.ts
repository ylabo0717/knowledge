import type { feedItem } from '@knowledge/contract';
import { listFeed, listMuted, type NoteFeedItem } from '@knowledge/core';
import { z } from 'zod';
import { requireScope, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';
import { cursorCodec } from './cursor.js';
import { summaryOutputs, type ToSummaryOutput } from './notes.js';

/** フィードの nextCursor の中身（届いた順の番号）。並びを届いた順にする前の形（公開した日時と版の ID）は 400 */
const feedCursor = cursorCodec(z.object({ seq: z.number().int() }));

function toFeedItemOutput(
  { note, kind, revision, excerpt, authorType, firstPost, at, seq }: NoteFeedItem,
  toSummary: ToSummaryOutput,
): z.input<typeof feedItem> {
  return {
    note: toSummary(note),
    kind,
    revision,
    // フィードのノートは公開したことがあるので、公開中の版がある
    publishedRevision: note.revision ?? revision,
    excerpt,
    authorType,
    firstPost,
    at: at.toISOString(),
    seq,
  };
}

/** フィードの手続き */
export function feedRouter(deps: AppDeps) {
  return os.feed
    .use(signedIn(deps))
    .use(requireScope)
    .handler(async ({ context, input }) => {
      const page = await listFeed(deps, context.viewer, {
        after: input.cursor === undefined ? undefined : feedCursor.decode(input.cursor),
        limit: input.limit,
        muted: input.muted === 'hide' ? await listMuted(deps, context.viewer) : undefined,
        excludeAiGenerated: input.aiGenerated === 'hide',
      });
      const toSummary = await summaryOutputs(
        deps,
        page.items.map((item) => item.note),
      );
      return {
        items: page.items.map((item) => toFeedItemOutput(item, toSummary)),
        nextCursor: page.next && feedCursor.encode(page.next),
      };
    });
}
