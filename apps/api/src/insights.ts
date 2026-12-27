import type { myInsights } from '@knowledge/contract';
import {
  getMyInsights,
  getNoteInsight,
  getYearReview,
  type MyInsights,
  type ReviewedNote,
} from '@knowledge/core';
import type { z } from 'zod';
import { requireScope, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';
import { summaryOutputs, toSummaryOutput } from './notes.js';

/** 中核のマイページの数字を、応答の形にする。ノートごとの数は、一覧と同じノートの見出しに足す */
function toInsightsOutput({
  rollupStartedAt,
  inheritedCount,
  contributions,
  contributionPeriod,
  months,
  notes,
}: MyInsights): z.input<typeof myInsights> {
  return {
    rollupStartedAt: rollupStartedAt?.toISOString() ?? null,
    inheritedCount,
    contributions,
    contributionPeriod,
    months,
    notes: notes.map(({ note, likes, comments, readersToday: _, ...numbers }) => ({
      ...toSummaryOutput(note, { likeCount: likes, commentCount: comments }),
      ...numbers,
    })),
  };
}

/**
 * マイページの数字。返すのは本人の数字だけなので、
 * 画面のセッションに加えて、読み取りのスコープのトークンからも読める
 */
export function insightsRouter(deps: AppDeps) {
  return os.me.insights
    .use(signedIn(deps))
    .use(requireScope)
    .handler(async ({ context }) => toInsightsOutput(await getMyInsights(deps, context.viewer)));
}

/** 年間ふりかえり（GET /me/years/{year}） */
export function yearReviewRouter(deps: AppDeps) {
  return os.me.yearReview
    .use(signedIn(deps))
    .use(requireScope)
    .handler(async ({ context, input: { year }, errors }) => {
      const review = await getYearReview(deps, context.viewer, year);
      if (review === null) throw errors.NOT_FOUND();
      const { notes, topNotes, longRead, ...numbers } = review;
      const read = [...topNotes, ...(longRead === null ? [] : [longRead])];
      const toOutput = await summaryOutputs(deps, [...notes, ...read.map(({ note }) => note)]);
      const toReadOutput = ({ note, readers }: ReviewedNote) => ({ ...toOutput(note), readers });
      return {
        year,
        ...numbers,
        notes: notes.map(toOutput),
        topNotes: topNotes.map(toReadOutput),
        longRead: longRead && toReadOutput(longRead),
      };
    });
}

/** 自分のノート 1 つの読まれた数（GET /notes/{id}/insights） */
export function noteInsightRouter(deps: AppDeps) {
  return os.notes.insights
    .use(signedIn(deps))
    .use(requireScope)
    .handler(async ({ context, input, errors }) => {
      const insight = await getNoteInsight(deps, context.viewer, input.id);
      if (insight === null) throw errors.NOT_FOUND();
      const { likes, ...numbers } = insight;
      return { ...numbers, likeCount: likes };
    });
}
