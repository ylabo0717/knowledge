import { formatCount } from '../lib/insights-display';

/** 上に並べる数の 1 つ。名前（dt）の上に大きな数（dd）。名前が 2 行になるものと並んでも、数の高さをそろえる。日時のような数でないものは、文字にして渡す */
export function SummaryTile({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="flex flex-col-reverse justify-end gap-1 rounded-card bg-canvas px-4 py-3">
      <dt className="text-meta text-muted">{label}</dt>
      <dd className="m-0 font-bold text-title tabular-nums">
        {typeof value === 'number' ? formatCount(value) : value}
      </dd>
    </div>
  );
}
