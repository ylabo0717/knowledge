import { Toggle as UiToggle } from '@ui-sdk/react/toggle';
import type { ComponentProps } from 'react';
import { type ButtonSize, type ButtonTone, buttonClass } from './button';

/** 押している間の色。danger は赤（いいね）、accent は強調の色（ブックマーク、ピン留め、設定の切り替え） */
const pressedTone = {
  danger: 'data-pressed:border-danger/30 data-pressed:bg-danger-bg data-pressed:text-danger',
  accent: 'data-pressed:border-accent/30 data-pressed:bg-accent-soft data-pressed:text-accent',
} as const;

/** 押したままになるボタン。押している間は tone の淡い面に tone の色の文字と枠にする。base は押していない間の見た目。押せないときも、Button と同じくフォーカスを残す */
export function Toggle({
  base = 'default',
  tone = 'danger',
  size,
  ...props
}: Omit<ComponentProps<typeof UiToggle>, 'className'> & {
  base?: ButtonTone;
  tone?: keyof typeof pressedTone;
  size?: ButtonSize;
}) {
  return (
    <UiToggle
      focusableWhenDisabled
      className={`${buttonClass(base, size)} ${pressedTone[tone]} forced-colors:data-pressed:contrast-selected`}
      {...props}
    />
  );
}
