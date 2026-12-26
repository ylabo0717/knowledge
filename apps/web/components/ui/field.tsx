import { Field as UiField } from '@ui-sdk/react/field';
import type { ComponentProps } from 'react';

export { FieldLabel } from '@ui-sdk/react/field';

/** ラベルと入力欄を縦に並べる。中の部品（Input・Select）は、FieldLabel を名前にする */
export function Field(props: Omit<ComponentProps<typeof UiField>, 'className'>) {
  return <UiField className="grid grid-cols-1 gap-1" {...props} />;
}
