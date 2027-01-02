import { dayAt } from '../domain/day.js';
import type { Clock, SiteSettingsRepository } from '../ports/index.js';
import { siteSettings } from './admin.js';

/** 今日が何日かを、全体設定の時間帯で決める操作が使う接続口 */
export interface SiteDayDeps {
  siteSettings: SiteSettingsRepository;
  clock: Clock;
}

/** いまの全体設定の時間帯での、今日（YYYY-MM-DD） */
export async function siteToday(
  deps: SiteDayDeps,
  now = deps.clock.now(),
): Promise<{ today: string; timeZone: string }> {
  const { timeZone } = await siteSettings(deps);
  return { today: dayAt(now, timeZone), timeZone };
}
