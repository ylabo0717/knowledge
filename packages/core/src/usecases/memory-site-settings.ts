import type { SiteSettingsRepository } from '../ports/index.js';
import { INITIAL_SITE_SETTINGS } from './admin.js';

/** テスト用に、時間帯を timeZone にした全体設定を返す。ほかの項目は初期値で、変えられない */
export const memorySiteSettings = (
  timeZone = INITIAL_SITE_SETTINGS.timeZone,
): SiteSettingsRepository => ({
  get: async () => ({ ...INITIAL_SITE_SETTINGS, timeZone }),
  update: async () => false,
});
