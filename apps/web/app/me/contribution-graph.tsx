import { useLocale, useTranslations } from 'next-intl';
import { contributionLegend, type ContributionGraph as Graph } from '../../lib/insights-display';
import { ScrollArea } from '../scroll-area';

/** 1 行目に月の名前、続けて日曜から土曜の 7 マス。最初の列は曜日の見出し */
const weekColumn = 'grid grid-rows-[14px_repeat(7,10px)] gap-[3px]';

/** 1 日のマス。色の濃さは data-level（0 は編集セッションのない日） */
const dayCell =
  // biome-ignore lint/plugin: 10px のマスには印の角丸（6px）でも大きすぎて丸に見えるので、ここだけ 2px にする
  'size-2.5 rounded-[2px] forced-color-adjust-none data-[level=0]:bg-grass-0 data-[level=1]:bg-grass-1 data-[level=2]:bg-grass-2 data-[level=3]:bg-grass-3 data-[level=4]:bg-grass-4';

/**
 * 草（貢献グラフ）。列が週、行が日曜から土曜で、最後の列にある期間の終わりの日（ふつうは今日）が最後のマス。
 * 合計の文は、過去 1 年の草ならそのまま、暦の年の草なら year を渡してその年と書く。
 * 各マスの title と aria-label に日付と回数を持たせ、色だけに頼らない。
 * 狭い画面では枠の中だけを横に送る。direction: rtl の枠は右端から表示するので、
 * 開いたときに今日を含む最近の週が見える（中身は ltr に戻す）
 */
export function ContributionGraph({ graph, year }: { graph: Graph; year?: number }) {
  const t = useTranslations('ContributionGraph');
  const locale = useLocale();
  const monthLabel = new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const months = new Map<string, string[]>();
  for (const cell of graph.weeks.flatMap((week) => week.days)) {
    if (cell.count === null) continue;
    const month = cell.day.slice(0, 7);
    const days = months.get(month);
    if (days) days.push(cell.label);
    else months.set(month, [cell.label]);
  }
  const total =
    year === undefined
      ? t('total', { total: graph.total })
      : t('totalInYear', { year, total: graph.total });
  return (
    <>
      <p>{total}</p>
      <ScrollArea label={total} className="w-fit max-w-full [direction:rtl]">
        {/* 最後の週の月の名前（「12月」など）も右へはみ出せるよう、名前の幅だけ空ける */}
        <div className="flex w-max gap-[3px] pr-[2em] pb-1 text-label leading-[10px] text-muted [direction:ltr]">
          <div className={weekColumn} aria-hidden="true">
            <span />
            {graph.weeks[0]?.days.map(({ day }, i) => (
              // 行の見出しは 1 行おきに月・水・金だけを出す
              <span key={day}>{i % 2 === 1 ? weekday.format(new Date(day)) : null}</span>
            ))}
          </div>
          {graph.weeks.map((week) => (
            <div key={week.days[0]?.day} className={weekColumn}>
              {/* 月の名前は列の幅に収まらないので、右の列へはみ出させる */}
              <span className="w-2.5 whitespace-nowrap" aria-hidden="true">
                {week.month}
              </span>
              {week.days.map((cell) =>
                cell.count === null ? (
                  <span key={cell.day} className={dayCell} aria-hidden="true" />
                ) : (
                  <span
                    key={cell.day}
                    role="img"
                    className={dayCell}
                    data-level={cell.level}
                    title={cell.label}
                    aria-label={cell.label}
                  />
                ),
              )}
            </div>
          ))}
        </div>
      </ScrollArea>
      <div className="mt-1 flex items-center gap-[3px] text-label text-muted" aria-hidden="true">
        {t('less')}
        {contributionLegend.map(({ level }) => (
          <span key={level} className={dayCell} data-level={level} title={t(`legend.${level}`)} />
        ))}
        {t('more')}
      </div>
      <details>
        <summary>{t('daily')}</summary>
        {[...months].reverse().map(([month, days]) => (
          <details key={month}>
            <summary>{monthLabel.format(new Date(month + '-01'))}</summary>
            <ul>
              {days.map((label) => (
                <li key={label}>{label}</li>
              ))}
            </ul>
          </details>
        ))}
      </details>
    </>
  );
}
