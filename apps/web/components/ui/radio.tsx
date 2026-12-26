import { RadioIndicator, Radio as UiRadio } from '@ui-sdk/react/radio';
import type { ReactNode } from 'react';

/** ラジオボタンの組。名前は aria-labelledby で見出し（legend）から付け、並べ方は className で決める */
export { RadioGroup } from '@ui-sdk/react/radio';

/** ラジオボタンと、その名前になる文字。押すのは文字の上でもよい */
export function Radio({
  value,
  className,
  children,
}: {
  value: string;
  /** label の並べ方 */
  className?: string;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: UiRadio は radio の役割のボタンで、この label が名前になる
    <label className={className}>
      {/* ブラウザーのラジオボタンと同じ大きさと余白にする */}
      <UiRadio
        value={value}
        className="m-[3px_3px_0_5px] inline-grid size-[13px] shrink-0 place-items-center rounded-full border border-muted bg-bg p-0 data-checked:border-2 data-checked:border-accent"
      >
        {/* 強制カラー（Windows のハイコントラストなど）でも点を消さず、選んだことを枠の太さだけに頼らせない */}
        <RadioIndicator className="size-[7px] rounded-full bg-accent forced-color-adjust-none" />
      </UiRadio>
      {children}
    </label>
  );
}
