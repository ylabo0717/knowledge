import { isDeepStrictEqual } from 'node:util';
import { type OperationAuth, otherUser, usageMetricList, usageUnit } from '@knowledge/contract';
import {
  errorKind,
  getUsageContent,
  getUsageDistribution,
  getUsagePeople,
  getUsageReading,
  getUsageRecordedSince,
  getUsageRetention,
  getUsageSearches,
  getUsageSeries,
  getUsageWriting,
  recordUsage,
  type UsageAction,
  type UsageChannel,
  usageRecordSettings,
} from '@knowledge/core';
import { getLogger } from '@knowledge/logger';
import { ORPCError } from '@orpc/server';
import { authenticateRequest, requireScope, requireSession, signedIn } from './authenticate.js';
import { type AppDeps, os, type RequestContext } from './context.js';

/**
 * 利用の記録。画面が送る行動を受け取るほか、API でしか分からないこと
 * （トークンでの検索と、断った操作）を API が自分で記録する
 */

const logger = getLogger(['api', 'usage']);

type UsageDeps = Pick<
  AppDeps,
  | 'usage'
  | 'settingGroups'
  | 'siteSettings'
  | 'secrets'
  | 'ids'
  | 'clock'
  | 'tokens'
  | 'sessions'
  | 'loginAttempts'
>;

export function usageRouter(deps: AppDeps) {
  return os.recordUsage
    .use(signedIn(deps))
    .use(requireSession)
    .handler(async ({ context, input }) => {
      const { id, ...sent } = input;
      const action: UsageAction = sent.kind === 'stumble' ? { ...sent, operation: null } : sent;
      await noteUsage(deps, { userId: context.viewer.userId, channel: 'web', action }, id);
    });
}

/** いま効いている、利用の記録の残し方。だれでも読める「利用状況の記録について」の画面が使う */
export const usageRecordSettingsRouter = (deps: AppDeps) =>
  os.usageRecordSettings.handler(() => usageRecordSettings(deps));

/** 利用の統計。管理者のセッションと usage:read のトークンだけが読める（管理者かどうかは中核が確かめる）。人ごとの数は返さない */
export function usageStatsRouter(deps: AppDeps) {
  const stats = {
    stats: deps.usageStats,
    siteSettings: deps.siteSettings,
    clock: deps.clock,
    notes: deps.notes,
  };
  return {
    metrics: os.usage.metrics
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, errors }) => {
        const recorded = await getUsageRecordedSince(stats, context.viewer);
        if (recorded === 'forbidden') throw errors.FORBIDDEN();
        return { ...recorded, units: usageUnit.options, metrics: usageMetricList };
      }),
    series: os.usage.series
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const series = await getUsageSeries(stats, context.viewer, input);
        if (series === 'forbidden') throw errors.FORBIDDEN();
        return series;
      }),
    distribution: os.usage.distribution
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const distribution = await getUsageDistribution(stats, context.viewer, input);
        if (distribution === 'forbidden') throw errors.FORBIDDEN();
        return distribution;
      }),
    people: os.usage.people
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const people = await getUsagePeople(stats, context.viewer, input);
        if (people === 'forbidden') throw errors.FORBIDDEN();
        return people;
      }),
    retention: os.usage.retention
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, errors }) => {
        const retention = await getUsageRetention(stats, context.viewer);
        if (retention === 'forbidden') throw errors.FORBIDDEN();
        return retention;
      }),
    searches: os.usage.searches
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const searches = await getUsageSearches(stats, context.viewer, input);
        if (searches === 'forbidden') throw errors.FORBIDDEN();
        return searches;
      }),
    reading: os.usage.reading
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const reading = await getUsageReading(stats, context.viewer, input);
        if (reading === 'forbidden') throw errors.FORBIDDEN();
        return reading;
      }),
    writing: os.usage.writing
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const writing = await getUsageWriting(stats, context.viewer, input);
        if (writing === 'forbidden') throw errors.FORBIDDEN();
        return writing;
      }),
    content: os.usage.content
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const content = await getUsageContent(stats, context.viewer, {
          ...input,
          compare: input.compare === 'true',
        });
        if (content === 'forbidden') throw errors.FORBIDDEN();
        return content;
      }),
  };
}

/**
 * 行動を記録する。記録できなくても、頼まれた操作は止めない。ログには失敗の分類だけを残す（DB の失敗の文には、
 * 検索した言葉とだれかが入る）。id は画面が作ったもので、API が自分で記録するときは省く
 */
export async function noteUsage(
  deps: Pick<UsageDeps, 'usage' | 'settingGroups' | 'siteSettings' | 'secrets' | 'ids' | 'clock'>,
  event: { userId: string | null; channel: UsageChannel; action: UsageAction },
  id: string = deps.ids.newId(),
): Promise<void> {
  try {
    await recordUsage(deps, { id, ...event });
  } catch (error) {
    logger.error('利用の記録を書けなかった', {
      kind: event.action.kind,
      error: errorKind(error),
    });
  }
}

/** 画面の人の操作ではない要求（画面が自動で送るものと、AI が一時 URL へ送るファイル）。断っても、人の操作が止まったわけではない */
const AUTOMATIC: readonly (readonly string[])[] = [
  ['notes', 'recordView'],
  ['recordUsage'],
  ['preview'],
  ['attachments', 'uploadToUrl'],
];

/** ログインの前のつまずきを、1 時間に記録する上限。だれでも送れる要求なので、決めないかぎり消さない表を際限なく増やさせない */
export const ANONYMOUS_STUMBLES_PER_HOUR = 1000;
const HOUR_MS = 60 * 60 * 1000;

/**
 * 断り方のうち、つまずきと数えないもの。ログインが切れているだけのときと、試しすぎを止めたときと、
 * 書いた人とログインしている人が違うとき（ログインしている人の操作ではない）
 */
const NOT_STUMBLES = new Set<string>(['UNAUTHORIZED', 'TOO_MANY_LOGIN_ATTEMPTS', otherUser.code]);

interface Call {
  context: RequestContext;
  path: readonly string[];
  procedure: {
    '~orpc': { route: { method?: string }; meta: Partial<{ auth: OperationAuth }> };
  };
}

/**
 * 画面からの書き込みを断ったら、つまずきとして操作の名前とエラーの種類を記録し、エラーはそのまま投げる。
 * 読み取り（GET）は画面の先読みでも起きるので数えず、画面が実際にエラーを見せたときに送る。
 * トークンの要求は人の操作ではないので数えない
 */
export const recordStumbles =
  (deps: UsageDeps) =>
  async <T>(call: Call & { next: () => Promise<T> }): Promise<T> => {
    try {
      return await call.next();
    } catch (error) {
      await noteStumble(deps, call, error);
      throw error;
    }
  };

async function noteStumble(deps: UsageDeps, call: Call, error: unknown): Promise<void> {
  const { route, meta } = call.procedure['~orpc'];
  const code = error instanceof ORPCError ? String(error.code) : 'INTERNAL_SERVER_ERROR';
  if (route.method === 'GET' || NOT_STUMBLES.has(code)) return;
  if (AUTOMATIC.some((path) => isDeepStrictEqual(path, call.path))) return;
  try {
    const userId =
      meta.auth?.kind === 'none' ? await anonymous(deps) : await sessionUser(deps, call.context);
    if (userId === undefined) return;
    const action = { kind: 'stumble', operation: call.path.join('.'), code } as const;
    await noteUsage(deps, { userId, channel: 'web', action });
  } catch (failure) {
    logger.error('つまずきを記録できなかった', { error: errorKind(failure) });
  }
}

/** ログインの前なら、だれかは分からないので null。1 時間の上限を超えていれば undefined で、記録しない */
async function anonymous(deps: UsageDeps): Promise<null | undefined> {
  const now = deps.clock.now();
  const { count } = await deps.loginAttempts.hit('stumble', now, new Date(now.getTime() + HOUR_MS));
  return count > ANONYMOUS_STUMBLES_PER_HOUR ? undefined : null;
}

/** 画面のログインのセッションの人。トークンやログインしていない要求なら undefined */
async function sessionUser(deps: UsageDeps, context: RequestContext): Promise<string | undefined> {
  const viewer = await authenticateRequest(deps, context);
  return viewer?.kind === 'session' ? viewer.userId : undefined;
}
