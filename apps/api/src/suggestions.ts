import type { editSuggestion, readerSuggestion } from '@knowledge/contract';
import {
  applySuggestion,
  closeSuggestion,
  createReaderSuggestion,
  createSuggestion,
  listReaderSuggestions,
  listSuggestions,
  type NoteDraft,
  type Suggestion,
  type SuggestionContent,
  type SuggestionOrigin,
  suggestRelation,
  type Viewer,
  withdrawReaderSuggestion,
  withdrawSuggestion,
} from '@knowledge/core';
import type { z } from 'zod';
import { requireScope, requireSession, requireToken, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';
import { scanDraftOutput, toConnectedNoteOutput } from './notes.js';

function toContentOutput(content: SuggestionContent): z.input<typeof editSuggestion>['content'] {
  if (content.kind !== 'text') return content;
  const { target, ...text } = content;
  const { heading: headingText, paragraph, start } = target;
  return { ...text, headingText, paragraph, start };
}

/** 出した側の、書き手に見せる分。ユーザーとトークンの ID は含めない */
function toOriginOutput(origin: SuggestionOrigin): z.input<typeof editSuggestion>['origin'] {
  switch (origin.kind) {
    case 'token':
      return { kind: 'token', tokenName: origin.tokenName, baseVersion: origin.baseVersion };
    case 'reader': {
      const { kind, displayName, disabled, revision } = origin;
      return { kind, displayName, disabled, revision };
    }
    case 'review':
      return { kind: 'review', agent: origin.agent, baseVersion: origin.baseVersion };
    case 'peer': {
      const { userId: _, ...peer } = origin;
      return peer;
    }
  }
}

/** 中核の提案を応答の形にする */
function toSuggestionOutput({
  noteId: _,
  closedBy: _closedBy,
  content,
  origin,
  createdAt,
  closedAt,
  ...suggestion
}: Suggestion): z.input<typeof editSuggestion> {
  return {
    ...suggestion,
    content: toContentOutput(content),
    origin: toOriginOutput(origin),
    createdAt: createdAt.toISOString(),
    closedAt: closedAt?.toISOString() ?? null,
  };
}

/** もう閉じた案だったときのエラーの中身 */
const closedData = (suggestion: Suggestion) => ({
  data: { suggestion: toSuggestionOutput(suggestion) },
});

/** 下書きへの提案の手続き */
export function suggestionsRouter(deps: AppDeps) {
  const draftOutput = (viewer: Viewer, draft: NoteDraft) => scanDraftOutput(deps, viewer, draft);
  return {
    create: os.suggestions.create
      .use(signedIn(deps))
      .use(requireScope)
      .use(requireToken)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const { id } = input.params;
        const version = input.headers['if-match'];
        if (version === undefined) throw errors.PRECONDITION_REQUIRED();
        const result = await createSuggestion(deps, viewer, id, version, input.body);
        switch (result.kind) {
          case 'saved':
            return toSuggestionOutput(result.suggestion);
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'conflict':
            throw errors.CONFLICT({ data: { current: await draftOutput(viewer, result.current) } });
          case 'heading_not_found':
            throw errors.HEADING_NOT_FOUND();
          case 'text_not_found':
            throw errors.TEXT_NOT_FOUND();
          case 'text_not_unique':
            throw errors.TEXT_NOT_UNIQUE();
          case 'original_not_plain':
            throw errors.ORIGINAL_NOT_PLAIN();
          case 'replacement_not_plain':
            throw errors.REPLACEMENT_NOT_PLAIN();
          case 'paragraph_too_long':
            throw errors.PARAGRAPH_TOO_LONG();
          case 'too_complex':
            throw errors.PARAGRAPHS_UNAVAILABLE();
          case 'too_many':
            throw errors.TOO_MANY_SUGGESTIONS();
        }
      }),
    createRelation: os.suggestions.createRelation
      .use(signedIn(deps))
      .use(requireScope)
      .use(requireToken)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const version = input.headers['if-match'];
        if (version === undefined) throw errors.PRECONDITION_REQUIRED();
        const { reason, ...relation } = input.body;
        const { id } = input.params;
        const result = await suggestRelation(deps, viewer, id, version, relation, reason);
        switch (result.kind) {
          case 'saved':
            return toSuggestionOutput(result.suggestion);
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'conflict':
            throw errors.CONFLICT({ data: { current: await draftOutput(viewer, result.current) } });
          case 'refused':
            throw errors.RELATION_REFUSED({ data: { reason: result.reason } });
          case 'too_many_relations':
            throw errors.TOO_MANY_RELATIONS();
          case 'too_complex':
            throw errors.PARAGRAPHS_UNAVAILABLE();
          case 'too_many':
            throw errors.TOO_MANY_SUGGESTIONS();
        }
      }),
    list: os.suggestions.list
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const withClosed = input.status === 'all';
        const list = await listSuggestions(deps, context.viewer, input.id, { withClosed });
        if (list === null) throw errors.NOT_FOUND();
        return {
          version: list.version,
          suggestions: list.suggestions.map(({ suggestion, own, state, at, relation }) => ({
            ...toSuggestionOutput(suggestion),
            own,
            state,
            at,
            relation: relation && {
              note: toConnectedNoteOutput(relation),
              problem: relation.problem,
            },
          })),
        };
      }),
    apply: os.suggestions.apply
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const { id, suggestionId } = input.params;
        const version = input.headers['if-match'];
        if (version === undefined) throw errors.PRECONDITION_REQUIRED();
        const result = await applySuggestion(deps, viewer, id, suggestionId, version);
        switch (result.kind) {
          case 'applied':
            return {
              suggestion: toSuggestionOutput(result.suggestion),
              draft: await draftOutput(viewer, result.draft),
            };
          case 'not_found':
            throw errors.SUGGESTION_NOT_FOUND();
          case 'conflict':
            throw errors.CONFLICT({ data: { current: await draftOutput(viewer, result.current) } });
          case 'being_edited':
            throw errors.NOTE_BEING_EDITED({
              data: { current: await draftOutput(viewer, result.current) },
            });
          case 'already_closed':
            throw errors.SUGGESTION_CLOSED(closedData(result.suggestion));
          case 'changed':
          case 'ambiguous':
            throw errors.SUGGESTION_OUTDATED({ data: { reason: result.kind } });
          case 'original_not_plain':
          case 'replacement_not_plain':
            throw errors.SUGGESTION_OUTDATED({ data: { reason: 'not_plain' } });
          case 'refused':
            throw errors.SUGGESTION_OUTDATED({ data: { reason: result.reason } });
          case 'too_many_relations':
            throw errors.TOO_MANY_RELATIONS();
          case 'own_suggestion':
            throw errors.FORBIDDEN();
          case 'private_note':
            throw errors.NOTE_IS_PRIVATE();
          case 'too_complex':
            throw errors.PARAGRAPHS_UNAVAILABLE();
          case 'body_too_large':
            throw errors.BODY_TOO_LARGE();
        }
      }),
    close: os.suggestions.close
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const { id, suggestionId, ...closing } = input;
        const result = await closeSuggestion(deps, viewer, id, suggestionId, closing);
        switch (result.kind) {
          case 'closed':
            return toSuggestionOutput(result.suggestion);
          case 'not_found':
            throw errors.SUGGESTION_NOT_FOUND();
          case 'own_suggestion':
            throw errors.FORBIDDEN();
          case 'already_closed':
            throw errors.SUGGESTION_CLOSED(closedData(result.suggestion));
        }
      }),
    withdraw: os.suggestions.withdraw
      .use(signedIn(deps))
      .use(requireScope)
      .use(requireToken)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const result = await withdrawSuggestion(deps, viewer, input.id, input.suggestionId);
        switch (result.kind) {
          case 'closed':
            return toSuggestionOutput(result.suggestion);
          case 'not_found':
            throw errors.SUGGESTION_NOT_FOUND();
          case 'already_closed':
            throw errors.SUGGESTION_CLOSED(closedData(result.suggestion));
        }
      }),
  };
}

/** 送った読者に見せる形。下書きに入れたときのバージョン番号など、下書きのことは含めない */
function toReaderOutput({
  id,
  status,
  content,
  reason,
  origin,
  createdAt,
  closedAt,
  reply,
}: Suggestion): z.input<typeof readerSuggestion> {
  if (origin.kind !== 'reader' || content.kind !== 'text') {
    throw new Error(`修正提案 ${id} は読者が送ったものではない`);
  }
  const { original, replacement } = content;
  return {
    id,
    status,
    original,
    replacement,
    reason,
    revision: origin.revision,
    createdAt: createdAt.toISOString(),
    closedAt: closedAt?.toISOString() ?? null,
    reply,
  };
}

/** 公開中のノートへの、読者からの修正提案の手続き */
export function readerSuggestionsRouter(deps: AppDeps) {
  return {
    create: os.readerSuggestions.create
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context: { viewer }, input: { id, ...suggestion }, errors }) => {
        const result = await createReaderSuggestion(deps, viewer, id, suggestion);
        switch (result.kind) {
          case 'saved':
            return toReaderOutput(result.suggestion);
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'own_note':
            throw errors.FORBIDDEN();
          case 'closed':
            throw errors.COMMENTS_CLOSED();
          case 'revision_changed':
            throw errors.REVISION_CHANGED({ data: { revision: result.revision } });
          case 'text_not_unique':
            throw errors.TEXT_NOT_UNIQUE();
          case 'original_not_plain':
            throw errors.ORIGINAL_NOT_PLAIN();
          case 'replacement_not_plain':
            throw errors.REPLACEMENT_NOT_PLAIN();
          case 'paragraph_too_long':
            throw errors.PARAGRAPH_TOO_LONG();
          case 'too_complex':
            throw errors.PARAGRAPHS_UNAVAILABLE();
          case 'too_many':
            throw errors.TOO_MANY_SUGGESTIONS();
        }
      }),
    list: os.readerSuggestions.list
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const suggestions = await listReaderSuggestions(deps, viewer, input.id);
        if (suggestions === null) throw errors.NOT_FOUND();
        return { suggestions: suggestions.map(toReaderOutput) };
      }),
    withdraw: os.readerSuggestions.withdraw
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const result = await withdrawReaderSuggestion(deps, viewer, input.id, input.suggestionId);
        switch (result.kind) {
          case 'closed':
            return toReaderOutput(result.suggestion);
          case 'not_found':
            throw errors.SUGGESTION_NOT_FOUND();
          case 'already_closed':
            throw errors.SUGGESTION_CLOSED({
              data: { suggestion: toReaderOutput(result.suggestion) },
            });
        }
      }),
  };
}
