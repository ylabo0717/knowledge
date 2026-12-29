import {
  Tooltip as UiTooltip,
  TooltipContent as UiTooltipContent,
  TooltipTrigger as UiTooltipTrigger,
} from '@ui-sdk/react/tooltip';
import type { ComponentProps, ReactNode } from 'react';
import { HelpIcon } from './icons';

/** 部品の既定（600 ミリ秒）は、押せないわけを知りたい人には長い */
const DELAY = 300;

/** 白い面の上でも、暗くした画面の上でも見分けられるよう、文字の色を地にする */
function Tip({ children }: { children: ReactNode }) {
  return (
    <UiTooltipContent
      sideOffset={8}
      className="z-20 box-border w-max max-w-[min(24rem,calc(100vw-2rem))] rounded-control border border-transparent bg-fg px-3 py-2 text-start text-meta font-normal whitespace-normal text-bg shadow-md"
    >
      {children}
    </UiTooltipContent>
  );
}

/**
 * ボタン（trigger）に、ポインターを重ねるかフォーカスを移したときだけ短い説明（tip）を出す。画面の並びは動かさない。
 * 押しても出すので、重ねる操作のない指の画面でも読める。tip が null なら何も出さず、ボタンだけにする
 */
export function Tooltip({
  tip,
  trigger,
}: {
  tip: string | null;
  trigger: ComponentProps<typeof UiTooltipTrigger>['render'];
}) {
  return (
    <UiTooltip delay={DELAY} disabled={tip === null} toggleable={tip !== null} type="description">
      <UiTooltipTrigger render={trigger} />
      {tip !== null && <Tip>{tip}</Tip>}
    </UiTooltip>
  );
}

/** 項目名の横に置く「?」。項目の説明を、読みたい人にだけ出す。label は読み上げるボタンの名前 */
export function HelpTip({ label, children }: { label: string; children: string }) {
  return (
    <UiTooltip delay={DELAY} toggleable type="description">
      <UiTooltipTrigger
        aria-label={label}
        className="inline-flex cursor-help items-center justify-center rounded-full border-0 bg-transparent p-1 text-muted hover:text-accent pointer-coarse:min-h-10 pointer-coarse:min-w-10"
      >
        <HelpIcon />
      </UiTooltipTrigger>
      <Tip>{children}</Tip>
    </UiTooltip>
  );
}
