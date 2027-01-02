import { INITIAL_SITE_SETTINGS } from '@knowledge/core';
import { schema } from '@knowledge/db';
import { type SQL, sql } from 'drizzle-orm';

const { siteSettings } = schema;

/**
 * 時間帯の名前を、SQL の文字の値にする。引数（$1）で渡すと、同じ式を 2 回書いたときに別の引数になり、DB が同じ式とみなさず、
 * group by では断り、窓関数では並べ替えが増える
 */
function zone(timeZone: string): SQL {
  if (!/^[A-Za-z0-9_+/-]+$/.test(timeZone)) throw new Error(`時間帯の名前ではない: ${timeZone}`);
  return sql.raw(`'${timeZone}'`);
}

/** 日時 at の、timeZone（名前か、名前を読む式）の暦の日（date 型）。中核の dayAt と同じ */
export const dayIn = (at: unknown, timeZone: string | SQL): SQL =>
  sql`(${at} at time zone ${typeof timeZone === 'string' ? zone(timeZone) : timeZone})::date`;

/** 全体設定の時間帯。中核の siteSettings と同じく、保存していなければ初期値 */
export const SITE_TIME_ZONE = sql`coalesce((select ${siteSettings.timeZone} from ${siteSettings}), ${zone(INITIAL_SITE_SETTINGS.timeZone)})`;
