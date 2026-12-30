import type { revision as revisionSchema, revisionSummary } from '@knowledge/contract';
import {
  getRevision,
  listRevisions,
  previewMarkdown,
  type Revision,
  type RevisionSummary,
  restoreRevision,
} from '@knowledge/core';
import type { z } from 'zod';
import { requireScope, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';
import { scanDraftOutput } from './notes.js';

/** 中核の版の見出しを応答の形にする */
function toSummaryOutput(r: RevisionSummary): z.input<typeof revisionSummary> {
  return {
    number: r.number,
    title: r.title,
    author: r.author,
    authorType: r.authorType,
    trigger: r.trigger,
    charsAdded: r.charsAdded,
    charsRemoved: r.charsRemoved,
    startedAt: r.startedAt.toISOString(),
    endedAt: r.endedAt.toISOString(),
    createdAt: r.createdAt.toISOString(),
  };
}

function toRevisionOutput(r: Revision): z.input<typeof revisionSchema> {
  return {
    ...toSummaryOutput(r),
    tags: r.tags,
    emoji: r.emoji,
    aiGenerated: r.aiGenerated,
    markdown: r.body,
  };
}

/** 版の手続き */
export function revisionsRouter(deps: AppDeps) {
  return {
    list: os.revisions.list
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const history = await listRevisions(deps, context.viewer, input.id);
        if (history === null) throw errors.NOT_FOUND();
        return {
          publishedRevision: history.publishedRevision,
          revisions: history.revisions.map(toSummaryOutput),
        };
      }),
    get: os.revisions.get
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const found = await getRevision(
          deps,
          context.viewer,
          input.id,
          input.number,
          input.diff ?? null,
        );
        if (found === null) throw errors.NOT_FOUND();
        const output = toRevisionOutput(found.revision);
        // 引用の出典には、閲覧を許された版だけを、今の読者の権限で変換する。
        const rendered =
          input.render === 'html'
            ? await previewMarkdown(deps, context.viewer, output.markdown)
            : null;
        return {
          ...output,
          ...(rendered?.kind === 'rendered' ? { html: rendered.html } : {}),
          ...(found.diff === null ? {} : { diff: found.diff }),
        };
      }),
    restore: os.revisions.restore
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const { id, number } = input.params;
        const result = await restoreRevision(deps, context.viewer, id, number);
        switch (result.kind) {
          case 'restored':
          case 'unchanged':
            return scanDraftOutput(deps, result.draft);
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'forbidden':
            throw errors.FORBIDDEN();
          case 'being_edited':
            throw errors.NOTE_BEING_EDITED({
              data: { current: await scanDraftOutput(deps, result.current) },
            });
        }
      }),
  };
}
