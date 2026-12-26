import { useTranslations } from 'next-intl';
import type { CSSProperties } from 'react';
import type { DiffLine } from '../../../../../lib/api';
import { foldDiff, type NumberedLine } from '../../../../../lib/revision-diff';

/**
 * 差分の行の種類ごとの見た目。色に頼らず、足した行と消した行は + と − の印を付け、読み上げには「追加」「削除」と読ませる。
 * ins・del でも包む
 */
const looks = {
  equal: { row: '', mark: ' ', label: null, Text: 'span' },
  delete: { row: 'bg-danger-bg', mark: '−', label: 'deleted', Text: 'del' },
  insert: { row: 'bg-added-bg', mark: '+', label: 'added', Text: 'ins' },
} as const;

/**
 * 行ごとの差分。左から比べた版の行番号、この版の行番号、+ か −、行の中身。
 * 変わった行から離れた変わっていない行は畳み、押すと開く（lib/revision-diff.ts）
 */
export function LineDiff({ lines }: { lines: DiffLine[] }) {
  const t = useTranslations('Revisions');
  const blocks = foldDiff(lines);
  // 行番号の欄の幅は、いちばん大きい番号の桁数に合わせる
  const digits = String(lines.length).length;
  return (
    <div
      className="overflow-hidden rounded-control border border-border font-mono text-code leading-normal"
      style={{ '--line-number-width': `${digits + 1}ch` } as CSSProperties}
    >
      {blocks.map((block) =>
        block.kind === 'line' ? (
          <Row key={keyOf(block.line)} line={block.line} />
        ) : (
          // 畳むのは変わっていない行なので、先頭の行の比べた版での番号はまとまりごとに違う
          <details key={`fold-${block.lines[0]?.before}`}>
            <summary className="cursor-pointer bg-subtle-bg px-2 py-0.5 font-sans text-muted">
              {t('unchanged', { lines: block.lines.length })}
            </summary>
            {block.lines.map((line) => (
              <Row key={keyOf(line)} line={line} />
            ))}
          </details>
        ),
      )}
    </div>
  );
}

/** 行ごとに、比べた版かこの版のどちらかの行番号が進むので、2 つの番号の組は重ならない */
const keyOf = (line: NumberedLine) => `${line.before}-${line.after}`;

function Row({ line }: { line: NumberedLine }) {
  const t = useTranslations('Revisions');
  const { row, mark, label, Text } = looks[line.op];
  const number = 'w-(--line-number-width) shrink-0 select-none pr-1 text-right text-muted';
  return (
    <div className={`flex ${row}`}>
      <span className={number}>{line.before}</span>
      <span className={number}>{line.after}</span>
      <span className="w-[2ch] shrink-0 select-none text-center" aria-hidden="true">
        {mark}
      </span>
      <Text className="min-w-0 flex-1 whitespace-pre-wrap pr-2 wrap-anywhere no-underline">
        {label !== null && <span className="sr-only">{t(label)}</span>}
        {line.text}
      </Text>
    </div>
  );
}
