'use client';

import { OTPInput, OTPInputGroup, OTPInputSeparator, OTPInputSlot } from '@ui-sdk/react/otp-input';

/**
 * 1 桁ずつのマスが並ぶ、数字のコードの入力欄。中身は 1 つの本物の入力欄なので、
 * 貼り付け・自動入力（autocomplete="one-time-code"）・元に戻す・矢印での移動がそのまま効く。
 * マスは、狭い画面や大きな文字では欄の幅に合わせて縮め、最後の桁まで見せる
 */
export function CodeInput({
  length,
  value,
  onValueChange,
  onComplete,
  invalid = false,
  readOnly = false,
  label,
}: {
  /** 桁数。前半と後半に分けて見せる */
  length: number;
  value: string;
  onValueChange: (value: string) => void;
  /** すべてのマスが埋まったとき（打つ・貼る・自動入力のどれでも）に、コードを渡す */
  onComplete: (code: string) => void;
  /** 違うコードだったときに true にする。マスを赤くし、横に揺らす */
  invalid?: boolean;
  /** 確かめている間は true にする。変えられないが、フォーカスは欄に残す */
  readOnly?: boolean;
  label: string;
}) {
  const half = Math.ceil(length / 2);
  const slot = (index: number) => (
    <OTPInputSlot
      key={index}
      index={index}
      className={[
        'relative flex aspect-square w-12 min-w-0 items-center justify-center rounded-control border font-mono text-title font-semibold transition-[border-color,box-shadow] duration-150 sm:w-14',
        invalid ? 'border-danger' : 'border-border-strong',
        readOnly ? 'bg-subtle-bg text-muted' : 'bg-bg text-fg',
        'data-active:border-accent data-active:ring-3 data-active:ring-accent/20 forced-colors:data-active:contrast-outline forced-colors:data-fake-caret:after:contrast-mark',
        "data-fake-caret:after:absolute data-fake-caret:after:h-7 data-fake-caret:after:w-0.5 data-fake-caret:after:animate-caret-blink data-fake-caret:after:bg-fg data-fake-caret:after:content-[''] motion-reduce:data-fake-caret:after:animate-none",
      ].join(' ')}
    />
  );
  return (
    <OTPInput
      maxLength={length}
      value={value}
      onValueChange={(next) => onValueChange(next)}
      onValueCommit={(code) => onComplete(code)}
      readOnly={readOnly}
      autoFocus
      aria-label={label}
      aria-invalid={invalid || undefined}
      className={`flex items-center gap-2 sm:gap-3 ${invalid ? 'animate-shake motion-reduce:animate-none' : ''}`}
    >
      <OTPInputGroup className="flex min-w-0 gap-2">
        {Array.from({ length: half }, (_, i) => slot(i))}
      </OTPInputGroup>
      <OTPInputSeparator className="text-muted" aria-hidden>
        –
      </OTPInputSeparator>
      <OTPInputGroup className="flex min-w-0 gap-2">
        {Array.from({ length: length - half }, (_, i) => slot(half + i))}
      </OTPInputGroup>
    </OTPInput>
  );
}
