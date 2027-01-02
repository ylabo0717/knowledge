import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import type { Words } from '../../../i18n/words';
import { axisMax, type PartialReason } from '../../../lib/usage-display';
import { ScrollArea } from '../../scroll-area';
import { columnHeader, numberCell, numberColumnHeader, rowHeader, table } from '../../styles';

/** 積む順の色。凡例も同じ順に並べる。色そのものが意味を持つので、Windows のコントラストテーマでも消さない */
const FILLS = [
  'bg-chart-1 forced-color-adjust-none',
  'bg-chart-2 forced-color-adjust-none',
  'bg-chart-3 forced-color-adjust-none',
] as const;
const STROKES = ['stroke-chart-1', 'stroke-chart-2'] as const;

/** 目盛りの線と数字。グラフの面の後ろに置く。目盛りは 0・半分・上の端の 3 本 */
function Grid({ top, unit = '' }: { top: number; unit?: string }) {
  return (
    <div aria-hidden="true" className="absolute inset-0">
      {[1, 0.5, 0].map((at) => (
        <div
          key={at}
          className="absolute inset-x-0 border-0 border-border border-t border-solid"
          style={{ bottom: `${at * 100}%` }}
        >
          <span className="absolute right-full -translate-y-1/2 pr-2 text-label text-muted tabular-nums">
            {top * at}
            {unit}
          </span>
        </div>
      ))}
    </div>
  );
}

/** グラフの色と名前の対応 */
function Legend({ names, line = false }: { names: readonly string[]; line?: boolean }) {
  return (
    <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-meta">
      {names.map((name, i) => (
        <li key={name} className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`${FILLS[i]} ${line ? 'h-0.5 w-4' : 'size-3 rounded-tag'}`}
          />
          {name}
        </li>
      ))}
    </ul>
  );
}

/** ポインターを載せた列の数を、グラフの真ん中に近い側の横に出す（端で切れないように）。同じ数は下の表でも読める */
function Tip({ at, children }: { at: number; children: ReactNode }) {
  return (
    <span
      className={`pointer-events-none absolute top-0 z-10 hidden w-max ${at < 0.5 ? 'left-full' : 'right-full'} rounded-control border border-border bg-bg px-3 py-2 text-left text-fg text-label shadow-md group-hover:block`}
    >
      {children}
    </span>
  );
}

/** 時間の推移の横の軸。名前が重ならないよう、いちばん新しい期間から数えて間引く。狭い画面ではさらに間引く */
function TimeAxis({ labels }: { labels: { key: string; label: string }[] }) {
  const every = Math.ceil(labels.length / 14);
  const everyNarrow = every * Math.ceil(labels.length / every / 6);
  return labels.map(({ key, label }, i) => {
    const back = labels.length - 1 - i;
    return (
      <span key={key} className="min-w-0 flex-1 text-center text-label text-muted">
        {back % every === 0 && (
          <span
            className={`-mx-8 inline-block w-max ${back % everyNarrow === 0 ? '' : 'max-sm:invisible'}`}
          >
            {label}
          </span>
        )}
      </span>
    );
  });
}

/** グラフの 1 列 */
export interface Column {
  key: string;
  label: string;
  /** 名前の下に添える言葉 */
  note?: string | undefined;
  /** 吹き出しと表に出す名前。なければ label */
  title?: string;
  /** 数がそろっていない理由。棒を薄くして、名前に印を添える */
  partial?: PartialReason | undefined;
  /** 積む値。分からなければ null */
  values: (number | null)[];
}

/** 吹き出しと表に出す期間の名前。数がそろっていない期間には印を添える */
const fullTitle = (
  { title, label, partial }: Pick<Column, 'title' | 'label' | 'partial'>,
  t: Words<'UsageCharts'>,
) => (partial ? t(partial, { label: title ?? label }) : (title ?? label));

/**
 * 棒を積んだグラフ。棒の上に合計を出す。列が多いときは、数と名前を間引き（吹き出しと表では全部読める）、狭い画面では横に送る。
 * 読み上げには、グラフの代わりに下の表を使う
 */
export function StackedColumns({
  names,
  columns,
  format: given,
  slim = false,
}: {
  names: readonly string[];
  columns: Column[];
  /** 値の書き方（「3件」など）。省けば人数 */
  format?: (value: number) => string;
  /** 時間の推移のように、棒を細くする */
  slim?: boolean;
}) {
  const t = useTranslations('UsageCharts');
  const total = (c: Column) => c.values.reduce<number>((sum, v) => sum + (v ?? 0), 0);
  const format = given ?? ((count: number) => t('people', { count }));
  const text = (value: number | null | undefined) => (value == null ? '−' : format(value));
  const top = axisMax(columns.map(total));
  return (
    <figure className="m-0 mt-3">
      {names.length > 1 && <Legend names={names} />}
      <div aria-hidden="true" className="overflow-x-auto pt-10 pr-3 pl-10">
        <div
          className="relative flex h-44"
          style={{ minWidth: `${columns.length * (slim ? 14 : 56)}px` }}
        >
          <Grid top={top} />
          {columns.map((c, i) => (
            <div
              key={c.key}
              className="group relative flex h-full min-w-0 flex-1 flex-col items-center justify-end"
            >
              {(!slim || columns.length <= 14) && (
                <span className="font-bold text-label tabular-nums">
                  {c.values.every((v) => v === null) ? '−' : total(c)}
                </span>
              )}
              <div
                className={`relative flex ${slim ? 'w-3/5 max-w-6' : 'w-7/10 max-w-24'} flex-col-reverse gap-0.5 ${c.partial ? 'opacity-50' : ''}`}
                style={{ height: `${(total(c) / top) * 100}%` }}
              >
                {c.values.map((value, j) =>
                  !value ? null : (
                    <div
                      key={names[j]}
                      className={`${FILLS[j]} min-h-0.5`}
                      style={{ flex: `${value} 0 0` }}
                    />
                  ),
                )}
              </div>
              <Tip at={i / columns.length}>
                <b>{fullTitle(c, t)}</b>
                {names.map((name, j) => (
                  <span key={name} className="block">
                    {name} {text(c.values[j])}
                  </span>
                ))}
              </Tip>
            </div>
          ))}
        </div>
        <div className="flex pt-1.5" style={{ minWidth: `${columns.length * (slim ? 14 : 56)}px` }}>
          {slim ? (
            <TimeAxis labels={columns} />
          ) : (
            columns.map((c) => (
              <span key={c.key} className="min-w-0 flex-1 text-center text-label">
                <span className="block">{c.label}</span>
                {c.note !== undefined && <span className="block text-muted">{c.note}</span>}
              </span>
            ))
          )}
        </div>
      </div>
      <Numbers
        head={names}
        rows={columns.map((c) => ({
          key: c.key,
          name: fullTitle(c, t),
          cells: c.values.map(text),
        }))}
      />
    </figure>
  );
}

/** グラフと同じ数の表。閉じておき、数を正確に読みたいときと読み上げのときに開く */
function Numbers({
  head,
  rows,
}: {
  head: readonly string[];
  rows: { key: string; name: string; cells: string[] }[];
}) {
  const t = useTranslations('UsageCharts');
  return (
    <details className="mt-3 text-meta">
      <summary className="w-fit text-muted">{t('showTable')}</summary>
      <ScrollArea label={head.join(' / ')}>
        <table className={table}>
          <thead>
            <tr>
              <td className={columnHeader} />
              {head.map((name) => (
                <th key={name} scope="col" className={numberColumnHeader}>
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ key, name, cells }) => (
              <tr key={key}>
                <th scope="row" className={`${rowHeader} font-normal`}>
                  {name}
                </th>
                {cells.map((cell, i) => (
                  <td key={head[i]} className={numberCell}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollArea>
    </details>
  );
}

/** 折れ線の 1 点。割合（0〜1）で、分からないところは null */
export interface RatePoint {
  key: string;
  label: string;
  title?: string;
  partial?: PartialReason | undefined;
  rates: (number | null)[];
  /** 割合の割る数。少ない件数での 100% を読み違えないよう、吹き出しと表に添える */
  of?: number;
}

/** 割合の推移の折れ線。縦の軸は 0〜100%。値のない点は線をつながない */
export function RateLines({ names, points }: { names: readonly string[]; points: RatePoint[] }) {
  const t = useTranslations('UsageCharts');
  /** 点は列の真ん中に置く */
  const x = (i: number) => ((i + 0.5) / points.length) * 100;
  const text = (rate: number | null) => (rate === null ? '−' : `${Math.round(rate * 100)}%`);
  const full = ({ of }: RatePoint, rate: number | null) =>
    rate === null || of === undefined ? text(rate) : t('rateOf', { rate: text(rate), of });
  return (
    <figure className="m-0 mt-3">
      {names.length > 1 && <Legend names={names} line />}
      <div aria-hidden="true" className="overflow-x-auto pt-6 pr-3 pl-12">
        <div className="relative h-40" style={{ minWidth: `${points.length * 14}px` }}>
          <Grid top={100} unit="%" />
          {/* 数は下の表で読めるので、読み上げでは飛ばす */}
          <svg
            aria-hidden="true"
            className="absolute inset-0 size-full overflow-visible"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
          >
            {names.map((name, j) => (
              <path
                key={name}
                d={linePath(
                  points.map((p) => p.rates[j] ?? null),
                  x,
                )}
                className={`${STROKES[j]} fill-none`}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
          <div className="absolute inset-0 flex">
            {points.map((p, i) => (
              <div key={p.key} className="group relative h-full min-w-0 flex-1 hover:bg-fg/5">
                {p.rates.map((rate, j) =>
                  rate === null ? null : (
                    <span
                      key={names[j]}
                      className={`absolute left-1/2 size-2 -translate-x-1/2 translate-y-1/2 rounded-full ${FILLS[j]} ring-2 ring-bg forced-colors:ring-0`}
                      style={{ bottom: `${rate * 100}%` }}
                    >
                      {i === points.length - 1 && (
                        <b className="absolute bottom-full left-1/2 mb-1 -translate-x-1/2 text-label forced-color-adjust-auto">
                          {text(rate)}
                        </b>
                      )}
                    </span>
                  ),
                )}
                <Tip at={i / points.length}>
                  <b>{fullTitle(p, t)}</b>
                  {names.map((name, j) => (
                    <span key={name} className="block">
                      {name} {full(p, p.rates[j] ?? null)}
                    </span>
                  ))}
                </Tip>
              </div>
            ))}
          </div>
        </div>
        <div className="flex pt-1.5" style={{ minWidth: `${points.length * 14}px` }}>
          <TimeAxis labels={points} />
        </div>
      </div>
      <Numbers
        head={names}
        rows={points.map((p) => ({
          key: p.key,
          name: fullTitle(p, t),
          cells: p.rates.map((rate) => full(p, rate)),
        }))}
      />
    </figure>
  );
}

function linePath(rates: (number | null)[], x: (i: number) => number): string {
  return rates
    .map((rate, i) => {
      if (rate === null) return '';
      const joined = i > 0 && rates[i - 1] !== null;
      return `${joined ? 'L' : 'M'}${x(i)} ${100 - rate * 100}`;
    })
    .join('');
}

/** 横の棒の 1 行 */
export interface Bar {
  name: string;
  /** 積む値。1 つなら 1 本の棒 */
  values: number[];
  /** 棒の右に出す数と、薄く添える言葉 */
  text: string;
  note?: string;
}

/** 横の棒を並べたもの。いちばん長い行を端まで伸ばす。名前と数の欄は、文字を大きくしたときは縮めて棒の場所を残す。names は積んだ値の名前で、1 つしか積まないなら省く */
export function Bars({
  rows,
  names = [],
  of,
}: {
  rows: Bar[];
  names?: readonly string[];
  /** 全体の数。渡すと、棒の長さを全体に対する割合にし、残りを薄く塗る */
  of?: number;
}) {
  const total = ({ values }: Bar) => values.reduce((sum, v) => sum + v, 0);
  const top = Math.max(1, of ?? 0, ...rows.map(total));
  return (
    <div className="mt-4">
      {names.length > 0 && <Legend names={names} />}
      <dl className="m-0 mt-3 grid gap-3">
        {rows.map((row) => (
          <div
            key={row.name}
            className="grid grid-cols-[minmax(0,8.5em)_minmax(2rem,1fr)_minmax(0,6em)] sm:grid-cols-[minmax(0,11em)_minmax(2rem,1fr)_minmax(0,7em)] items-center gap-2 text-meta"
          >
            <dt>{row.name}</dt>
            <div aria-hidden="true" className={`h-5 ${of === undefined ? '' : 'bg-dim-bg'}`}>
              <div
                className="flex h-full gap-0.5"
                style={{ width: `${(total(row) / top) * 100}%` }}
              >
                {row.values.map((value, i) =>
                  value === 0 ? null : (
                    <div
                      key={names[i] ?? row.name}
                      className={`${FILLS[i]} min-w-0.5`}
                      style={{ flex: `${value} 0 0` }}
                    />
                  ),
                )}
              </div>
            </div>
            <dd className="m-0 font-bold tabular-nums">
              <span className="mr-1 inline-block">{row.text}</span>
              {row.note !== undefined && (
                <span className="inline-block font-normal text-muted">{row.note}</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
