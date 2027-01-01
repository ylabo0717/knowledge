import type { revision as revisionSchema, revisionSummary } from '@knowledge/contract';
import {
  getRevision,
  listRevisions,
  type Revision,
  type RevisionSummary,
  restoreRevision,
} from '@knowledge/core';
import { type DefaultTreeAdapterTypes, parseFragment, serialize } from 'parse5';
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
    copiedAgentEdits: r.authorType === 'human' && r.agentRevision === r.number,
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

/**
 * 版に保存した HTML には、公開時に解決した内部リンクの ID が含まれる。
 * 引用には文字と構造だけを渡す。リンクと下見の印から、今は読めないリンク先の有無も分からないようにする。
 */
export function quoteHtml(html: string) {
  const root = parseFragment(html);
  function clean(parent: DefaultTreeAdapterTypes.ParentNode) {
    parent.childNodes = parent.childNodes.flatMap((node): DefaultTreeAdapterTypes.ChildNode[] => {
      if (!('tagName' in node)) return node.nodeName === '#text' ? [node] : [];
      const classes = node.attrs.find((a) => a.name === 'class')?.value.split(' ') ?? [];
      if (classes.includes('link-preview-slot') || node.tagName === 'template') return [];
      clean(node);
      if (node.tagName === 'a' || classes.some((c) => c.startsWith('wikilink-'))) {
        if (node.attrs.some((a) => a.name.startsWith('data-footnote-'))) return [];
        return node.childNodes;
      }
      node.attrs = node.attrs.filter((a) => ['class', 'rowspan', 'colspan'].includes(a.name));
      return [node];
    });
  }
  clean(root);
  return serialize(root);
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
          input.render === 'html',
        );
        if (found === null) throw errors.NOT_FOUND();
        const output = toRevisionOutput(found.revision);
        const { renderedHtml } = found.revision;
        return {
          ...output,
          ...(renderedHtml == null ? {} : { html: quoteHtml(renderedHtml) }),
          ...(found.diff === null ? {} : { diff: found.diff }),
        };
      }),
    restore: os.revisions.restore
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const { id, number } = input.params;
        const version = input.headers['if-match'];
        if (version === undefined) throw errors.PRECONDITION_REQUIRED();
        const result = await restoreRevision(deps, context.viewer, id, number, version);
        switch (result.kind) {
          case 'restored':
          case 'unchanged':
            return scanDraftOutput(deps, context.viewer, result.draft);
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'forbidden':
            throw errors.FORBIDDEN();
          case 'conflict':
            throw errors.CONFLICT({
              data: { current: await scanDraftOutput(deps, context.viewer, result.current) },
            });
          case 'being_edited':
            throw errors.NOTE_BEING_EDITED({
              data: { current: await scanDraftOutput(deps, context.viewer, result.current) },
            });
        }
      }),
  };
}
