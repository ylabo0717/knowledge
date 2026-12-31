import { Field as UiField } from '@ui-sdk/react/field';
import type { ComponentProps } from 'react';

export { FieldDescription, FieldLabel } from '@ui-sdk/react/field';

/** 項目の名前と中身の並べ方。広い画面では左に名前、右に中身を置き、名前の文字を中身の 1 行目にそろえる */
export const labeledRow =
  'grid grid-cols-1 gap-x-8 gap-y-2 sm:grid-cols-[11rem_minmax(0,1fr)] sm:items-baseline';

/** ラベルと入力欄を縦に並べる。中の部品（Input・Select）は、FieldLabel を名前にする */
export function Field(props: Omit<ComponentProps<typeof UiField>, 'className'>) {
  return <UiField className="grid grid-cols-1 gap-1" {...props} />;
}

/** ラベルの右に入力欄を置く Field。中には FieldLabel と、欄を入れた要素の 2 つを並べる */
export function RowField(props: Omit<ComponentProps<typeof UiField>, 'className'>) {
  return <UiField className={labeledRow} {...props} />;
}
