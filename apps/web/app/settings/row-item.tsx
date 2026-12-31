import type { ReactNode } from 'react';
import { FieldDescription, FieldLabel, labeledRow, RowField } from '../../components/ui/field';
import { hint } from '../styles';
import { ItemName } from './item-name';

/**
 * 名前の右に欄（children）を置く 1 項目。欄の下には、入力の形と、元に戻せない結果や使えなくなることだけを出す（guide）。
 * ほかの説明は名前の横の「?」に入れる（help）
 */
export function RowItem({
  label,
  help,
  guide,
  children,
}: {
  label: string;
  help?: string | undefined;
  guide?: ReactNode;
  children: ReactNode;
}) {
  return (
    <RowField>
      <ItemName label={label} help={help}>
        <FieldLabel className="font-bold">{label}</FieldLabel>
      </ItemName>
      <div className="grid min-w-0 grid-cols-1 gap-1">
        {children}
        {guide && <FieldDescription className={`${hint} m-0`}>{guide}</FieldDescription>}
      </div>
    </RowField>
  );
}

/** 名前のない行。ボタンや知らせを、上の項目の欄の左端にそろえる */
export function RowContent({ children }: { children: ReactNode }) {
  return (
    <div className={labeledRow}>
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:col-start-2">{children}</div>
    </div>
  );
}
