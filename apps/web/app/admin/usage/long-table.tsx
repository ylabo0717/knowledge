import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { ScrollArea } from '../../scroll-area';
import { table } from '../../styles';

/** はじめに並べる行の数。残りは開いて見る */
const FIRST_ROWS = 8;

/** 行の多い表。はじめの行だけを出し、残りは畳む */
export function LongTable({
  label,
  head,
  rows,
  cut,
}: {
  /** 表を横に送る枠の名前 */
  label: string;
  head: ReactNode;
  rows: ReactNode[];
  /** API の上限で、入りきらなかった行があるか */
  cut: boolean;
}) {
  const t = useTranslations('UsageTable');
  const part = (some: ReactNode[]) => (
    <ScrollArea label={label} className="mt-3">
      <table className={table}>
        <thead>
          <tr>{head}</tr>
        </thead>
        <tbody>{some}</tbody>
      </table>
    </ScrollArea>
  );
  return (
    <>
      {part(rows.slice(0, FIRST_ROWS))}
      {rows.length > FIRST_ROWS && (
        <details className="mt-3 text-meta">
          <summary className="w-fit cursor-pointer text-muted">
            {t('more', { count: rows.length - FIRST_ROWS })}
          </summary>
          {part(rows.slice(FIRST_ROWS))}
          {cut && <p className="text-muted">{t('limit', { rows: rows.length })}</p>}
        </details>
      )}
    </>
  );
}
