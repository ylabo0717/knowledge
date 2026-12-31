import { Input as UiInput } from '@ui-sdk/react/input';
import type { ComponentProps } from 'react';
import { fieldFocus, fieldFrame, fieldRow } from './surface';

/** 1 行の入力欄の見た目。候補の付いた入力欄（ComboboxInput・CommandInput）もこれにそろえる */
export const inputBox = `${fieldFrame} ${fieldFocus} ${fieldRow} px-3`;

export function Input({
  className,
  ...props
}: Omit<ComponentProps<typeof UiInput>, 'className'> & {
  /** 並べ方（幅など） */
  className?: string;
}) {
  return <UiInput className={`${inputBox} ${className ?? ''}`} {...props} />;
}
