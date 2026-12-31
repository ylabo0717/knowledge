import { useTranslations } from 'next-intl';
import { formatCount, type MonthRow } from '../../lib/insights-display';

/**
 * 12 か月の読者数の棒。今月だけを濃くし、数は今月といちばん多い月にだけ付ける（ほかの月は、棒に重ねるか「月ごとの表」で読む）。
 * 数の高さの分を空けるため、いちばん長い棒でも枠の 7 割にする
 */
export function MonthBars({ rows }: { rows: MonthRow[] }) {
  const t = useTranslations('MyPage');
  const last = rows.length - 1;
  const peak = rows.findIndex((row) => row.readersPercent === 100);
  return (
    <ol aria-label={t('readersByMonth')} className="m-0 flex h-28 list-none p-0">
      {rows.map((row, i) => {
        const text = t('monthReaders', { month: row.label, count: row.readers });
        return (
          <li key={row.month} title={text} className="flex min-w-0 flex-1 flex-col">
            <span className="sr-only">{text}</span>
            <span
              aria-hidden="true"
              className="flex flex-1 flex-col items-center justify-end border-border border-b"
            >
              {row.readers > 0 && (
                <>
                  {(i === last || i === peak) && (
                    <span className="text-label tabular-nums">{formatCount(row.readers)}</span>
                  )}
                  <span
                    className={`min-h-0.5 w-3/5 max-w-6 rounded-t-tag forced-color-adjust-none ${i === last ? 'bg-accent' : 'bg-accent-soft'}`}
                    style={{ height: `${row.readersPercent * 0.7}%` }}
                  />
                </>
              )}
            </span>
            <span aria-hidden="true" className="pt-1 text-center text-label text-muted">
              {Number(row.month.slice(5, 7))}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
