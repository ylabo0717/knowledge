import { SwitchThumb, Switch as UiSwitch } from '@ui-sdk/react/switch';
import type { ComponentProps } from 'react';

/**
 * オンとオフを切り替え、その場で効く設定のスイッチ。名前は aria-labelledby で付ける。
 * コントラストテーマでは面の色が消えるので、枠を付ける（つまみの動く幅が変わらないよう、枠の分だけ余白を減らす）
 */
export function Switch({
  checked,
  onCheckedChange,
  'aria-labelledby': labelledBy,
  'aria-describedby': describedBy,
}: Pick<ComponentProps<typeof UiSwitch>, 'aria-labelledby' | 'aria-describedby'> & {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <UiSwitch
      checked={checked}
      onCheckedChange={(next) => onCheckedChange(next)}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      className="inline-flex h-6.5 w-11 shrink-0 cursor-pointer items-center rounded-full border-0 bg-border-strong p-0.75 transition-colors data-checked:bg-primary forced-colors:border forced-colors:p-0.5 forced-colors:data-checked:contrast-selected"
    >
      <SwitchThumb className="size-5 rounded-full forced-colors:contrast-mark bg-bg transition-transform data-checked:translate-x-4.5 motion-reduce:transition-none" />
    </UiSwitch>
  );
}
