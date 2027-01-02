import { forAdminPage, serverApi } from '../../../lib/api-server';
import { isoDay } from '../../../lib/own-notes';
import type { UsagePage } from '../../../lib/usage-display';
import { usagePath, usagePeriod, usageView } from '../../../lib/usage-period';

/** 利用状況の画面の始まり。記録の始まりを読み、URL で選んだ期間を決める */
export async function openUsage(
  page: UsagePage,
  searchParams: Promise<Record<string, string | string[] | undefined>>,
  options: { outlivesRecords?: boolean } = {},
) {
  const view = usageView(await searchParams);
  const path = usagePath(page, view);
  const api = await serverApi();
  const { recordedSince } = await forAdminPage(path, api.usage.metrics());
  const today = isoDay.format(new Date());
  const period = usagePeriod(view, { today, recordedSince, ...options });
  return {
    api,
    path,
    recordedSince,
    period,
    /** 期間を選ぶ部品（PeriodPicker など）に渡すもの */
    choice: { page, view, today, period },
  };
}
