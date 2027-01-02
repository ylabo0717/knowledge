import { withBoss } from '../tests/awkward-data.ts';
import { shots } from './shots.ts';

/** 写真に写る人数のもとになる、作り話の人のアドレス。撮ったあと、この人たちだけを消す */
const PEOPLE = "email like 'usage-%@example.com'";

/** 40 人が 120 日のあいだ使った記録。過ぎた日の記録は画面からも API からも作れないので、表に直に書く */
const RECORDS = [
  `insert into users (id, email, handle, display_name, created_at)
    select gen_random_uuid(), 'usage-' || i || '@example.com', 'usage-' || i, 'usage-' || i, now() - interval '121 days'
    from generate_series(1, 40) i`,
  `insert into user_active_days
      (user_id, day, reads, published, quests, found)
    select id, day, case when n % 4 = 0 or h % 5 = 0 then 0 else 1 + h % 4 end, (n % 5 = 1 and h % 9 = 0)::int, 0, 0
    from (
      select id, d::date as day, substr(handle, 7)::int as n, abs(hashtext(handle || d::date::text)) as h
      from users, generate_series(
        (now() at time zone 'Asia/Tokyo')::date - 120, (now() at time zone 'Asia/Tokyo')::date - 1, interval '1 day') d
      where ${PEOPLE}
    ) used
    where h % 100 < (case when extract(isodow from day) > 5 then 6 else 45 - n end)`,
];

const CLEANUP = [
  `delete from user_active_days where user_id in (select id from users where ${PEOPLE})`,
  `delete from users where ${PEOPLE}`,
];

const run = (statements: readonly string[]) =>
  withBoss(async (boss) => {
    for (const statement of statements) await boss.getDb().executeSql(statement);
  });

shots(
  'admin-usage',
  async ({ page, main, t, shoot }) => {
    // 前の撮影が途中で止まっていれば、残った人を先に消す
    await run([...CLEANUP, ...RECORDS]);
    try {
      const panel = (title: string) =>
        main.locator('section').filter({ has: page.getByRole('heading', { name: title }) });
      await page.setViewportSize({ width: 1060, height: 560 });
      await page.goto('/admin/usage');
      const readers = page.getByRole('link', { name: t.UsageTrend.name.readers, exact: true });
      await shoot('period', main, [
        main.getByRole('navigation', { name: t.UsageParts.lengths }),
        main.getByRole('link', { name: t.UsageParts.previous }),
        main.getByText(t.UsageParts.dates, { exact: true }),
        main.locator('dl > div').filter({ has: readers }),
      ]);

      await page.setViewportSize({ width: 1060, height: 900 });
      await readers.click();
      // 載せたままにすると、グラフの吹き出しが写る
      await page.mouse.move(0, 0);
      const trend = panel(t.UsageTrend.title.replace('{name}', t.UsageTrend.name.readers));
      await shoot('trend', trend, [
        trend.getByRole('navigation', { name: t.UsageParts.units }),
        trend.getByText(t.UsageCharts.showTable, { exact: true }),
      ]);
    } finally {
      await run(CLEANUP);
    }
  },
  'admin',
);
