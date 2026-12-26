import { CheckboxIndicator, Checkbox as UiCheckbox } from '@ui-sdk/react/checkbox';
import type { ComponentProps, ReactNode } from 'react';
import { CheckIcon } from './icons';

/** チェックボックスと、その名前になる文字。押すのは文字の上でもよい */
export function Checkbox({
  checked,
  disabled,
  onCheckedChange,
  'aria-describedby': describedBy,
  children,
}: Pick<ComponentProps<typeof UiCheckbox>, 'disabled' | 'aria-describedby'> & {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: UiCheckbox は checkbox の役割のボタンで、この label が名前になる
    <label className="flex items-center gap-1">
      {/* ブラウザーのチェックボックスと同じ大きさと余白にする。この大きさで角を丸めるとラジオボタンに見えるので、丸めない */}
      <UiCheckbox
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => onCheckedChange(next === true)}
        aria-describedby={describedBy}
        className="m-[3px_3px_3px_4px] inline-grid size-[13px] shrink-0 place-items-center border border-muted bg-bg p-0 text-bg data-checked:border-accent data-checked:bg-accent data-disabled:opacity-60"
      >
        <CheckboxIndicator className="grid place-items-center">
          <CheckIcon className="size-[11px]" strokeWidth={4} />
        </CheckboxIndicator>
      </UiCheckbox>
      {children}
    </label>
  );
}
