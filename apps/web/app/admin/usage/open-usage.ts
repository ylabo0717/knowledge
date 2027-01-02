import { getTimeZone } from 'next-intl/server';
import { forAdminPage, serverApi } from '../../../lib/api-server';
import { dayIn } from '../../../lib/site-time';
import type { UsagePage } from '../../../lib/usage-display';
import { trendOn, usagePath, usagePeriod, usageView } from '../../../lib/usage-period';

/** 利用状況の画面の始まり。記録の始まりを読み、URL で選んだ期間を決める */
export async function openUsage(
  page: UsagePage,
  searchParams: Promise<Record<string, string | string[] | undefined>>,
  /** ノートと一緒に残る数を見せる画面。利用の記録より前の期間も選べる */
  { keptWithNotes = false }: { keptWithNotes?: boolean } = {},
) {
  const view = usageView(await searchParams);
  const path = usagePath(page, view);
  const api = await serverApi();
  const { recordedSince, notesSince } = await forAdminPage(path, api.usage.metrics());
  const today = dayIn(new Date(), await getTimeZone());
  const period = usagePeriod(view, {
    ...{ today, recordedSince },
    countedSince: keptWithNotes ? earliest(recordedSince, notesSince) : recordedSince,
  });
  return {
    api,
    path,
    recordedSince,
    period,
    /** 期間を選ぶ部品（PeriodPicker など）に渡すもの */
    choice: { page, view, today, period, trend: trendOn(page, view) },
  };
}

const earliest = (...days: (string | null)[]): string | null =>
  days.filter((day) => day !== null).toSorted()[0] ?? null;
