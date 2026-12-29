import { RadioIndicator, Radio as UiRadio } from '@ui-sdk/react/radio';
import { type ComponentProps, type ReactNode, useId } from 'react';

/** ラジオボタンの組。名前は aria-labelledby で見出し（legend）から付け、並べ方は className で決める */
export { RadioGroup } from '@ui-sdk/react/radio';

/** 丸い印。ブラウザーのラジオボタンと同じ大きさと余白にする */
function Mark(
  props: Pick<ComponentProps<typeof UiRadio>, 'value' | 'aria-labelledby' | 'aria-describedby'>,
) {
  return (
    <UiRadio
      className="m-[3px_3px_0_5px] inline-grid size-[13px] shrink-0 place-items-center rounded-full border border-muted bg-bg p-0 data-checked:border-2 data-checked:border-accent"
      {...props}
    >
      {/* 強制カラー（Windows のハイコントラストなど）でも点を消さず、選んだことを枠の太さだけに頼らせない */}
      <RadioIndicator className="size-[7px] rounded-full bg-accent forced-color-adjust-none" />
    </UiRadio>
  );
}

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
      <Mark value={value} />
      {children}
    </label>
  );
}

/**
 * 選ぶ前に違いを比べてほしい選択肢の、面の大きなラジオボタン。アイコン・名前（label）・説明（guide）を並べ、選んでいるものを枠と地で示す。
 * 読み上げでは label だけを名前にし、guide は説明として読む
 */
export function RadioCard({
  value,
  icon,
  label,
  guide,
}: {
  value: string;
  icon: ReactNode;
  label: string;
  guide: string;
}) {
  const id = useId();
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: Mark は radio の役割のボタンで、label を名前にする
    <label className="grid min-w-0 cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 rounded-control border-[1.5px] border-border px-3 py-2.5 transition-colors hover:border-border-strong has-data-checked:border-accent has-data-checked:bg-accent-soft has-data-disabled:cursor-default sm:grid-cols-[minmax(0,1fr)_auto] sm:content-start sm:gap-y-1.5">
      <span className="flex text-lead text-accent">{icon}</span>
      <span className="grid min-w-0 sm:order-last sm:col-span-2">
        <span id={`${id}-label`} className="font-bold">
          {label}
        </span>
        <span id={`${id}-guide`} className="text-meta text-muted">
          {guide}
        </span>
      </span>
      <Mark value={value} aria-labelledby={`${id}-label`} aria-describedby={`${id}-guide`} />
    </label>
  );
}
