'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ArrowDownIcon } from '../../../../components/ui/icons';
import {
  duration,
  signed,
  sortThemes,
  type Theme,
  type ThemeSortKey,
} from '../../../../lib/usage-display';
import { columnHeader, numberCell, numberColumnHeader, rowHeader } from '../../../styles';
import { LongTable } from '../long-table';

/** タグごとの集計の表。見出しを押すと、その列の多い順に並べ替える */
export function ThemeTable({
  label,
  themes,
  cut,
}: {
  label: string;
  themes: Theme[];
  cut: boolean;
}) {
  const t = useTranslations('ThemeTable');
  const tTable = useTranslations('UsageTable');
  const [sortKey, setSortKey] = useState<ThemeSortKey>('reads');
  const most = Math.max(1, ...themes.map((theme) => theme.reads));
  const header = (key: ThemeSortKey) => (
    <th
      scope="col"
      aria-sort={key === sortKey ? 'descending' : 'none'}
      className={key === 'reads' ? columnHeader : numberColumnHeader}
    >
      <button
        type="button"
        onClick={() => setSortKey(key)}
        className={`inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 hover:text-fg ${key === sortKey ? 'font-bold text-fg' : 'text-muted'}`}
      >
        {t(`column.${key}`)}
        <ArrowDownIcon className={key === sortKey ? '' : 'opacity-30'} />
      </button>
    </th>
  );
  return (
    <LongTable
      label={label}
      cut={cut}
      head={
        <>
          <th scope="col" className={columnHeader}>
            {t('tag')}
          </th>
          {header('reads')}
          <th scope="col" className={columnHeader}>
            {t('trend')}
          </th>
          {header('change')}
          {header('notes')}
          {header('writers')}
          {header('perNote')}
          {header('averageSeconds')}
        </>
      }
      rows={sortThemes(themes, sortKey).map((theme) => (
        <tr key={theme.tag}>
          <th scope="row" className={`${rowHeader} font-normal`}>
            <Link href={`/tags/${encodeURIComponent(theme.tag)}`}>{theme.tag}</Link>
          </th>
          <td className={numberCell}>
            <span className="flex items-center gap-2">
              <span aria-hidden="true" className="flex h-4 w-16 shrink-0 sm:w-32">
                <span
                  className="bg-chart-1 forced-color-adjust-none"
                  style={{ width: `${(theme.reads / most) * 100}%` }}
                />
              </span>
              <b className="ml-auto">{theme.reads}</b>
            </span>
          </td>
          <td className={numberCell}>
            <Sparkline values={theme.trend} label={theme.trend.join(t('separator'))} />
          </td>
          <td className={numberCell}>{theme.change === null ? '−' : signed(theme.change)}</td>
          <td className={numberCell}>{theme.notes}</td>
          <td className={numberCell}>{theme.writers}</td>
          <td className={numberCell}>{theme.perNote.toFixed(1)}</td>
          <td className={numberCell}>
            {theme.averageSeconds === null ? '−' : duration(theme.averageSeconds, tTable)}
          </td>
        </tr>
      ))}
    />
  );
}

/** 表の中の小さな折れ線。下の端が 0 で、上の端はその行のいちばん多い期間。label は読み上げの名前 */
function Sparkline({ values, label }: { values: number[]; label: string }) {
  if (values.length < 2) return '−';
  const top = Math.max(1, ...values);
  const points = values.map(
    (value, i) => `${(i / (values.length - 1)) * 100},${20 - (value / top) * 20}`,
  );
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox="0 0 100 20"
      preserveAspectRatio="none"
      className="block h-5 w-28 overflow-visible"
    >
      <polyline
        points={points.join(' ')}
        className="fill-none stroke-chart-1"
        strokeWidth={2}
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
