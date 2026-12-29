import { SwitchThumb, Switch as UiSwitch } from '@ui-sdk/react/switch';
import type { ComponentProps, ReactNode } from 'react';

/**
 * オンとオフを切り替え、その場で効く設定のスイッチ。名前は aria-labelledby か、囲む label（LabeledSwitch）で付ける。
 * コントラストテーマでは面の色が消えるので、枠を付ける（つまみの動く幅が変わらないよう、枠の分だけ余白を減らす）
 */
export function Switch({
  checked,
  disabled,
  onCheckedChange,
  'aria-labelledby': labelledBy,
  'aria-describedby': describedBy,
}: Pick<ComponentProps<typeof UiSwitch>, 'disabled' | 'aria-labelledby' | 'aria-describedby'> & {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <UiSwitch
      checked={checked}
      disabled={disabled}
      onCheckedChange={(next) => onCheckedChange(next)}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      className="inline-flex h-6.5 w-11 shrink-0 cursor-pointer items-center rounded-full data-disabled:cursor-default data-disabled:opacity-60 border-0 bg-border-strong p-0.75 transition-colors data-checked:bg-primary forced-colors:border forced-colors:p-0.5 forced-colors:data-checked:contrast-selected"
    >
      <SwitchThumb className="size-5 rounded-full forced-colors:contrast-mark bg-bg transition-transform data-checked:translate-x-4.5 motion-reduce:transition-none" />
    </UiSwitch>
  );
}

/** スイッチと、その名前になる文字。押すのは文字の上でもよい */
export function LabeledSwitch({
  children,
  ...props
}: Omit<ComponentProps<typeof Switch>, 'aria-labelledby'> & { children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: Switch は switch の役割のボタンで、この label が名前になる
    <label className="flex w-fit cursor-pointer items-center gap-2 has-data-disabled:cursor-default">
      <Switch {...props} />
      {children}
    </label>
  );
}
