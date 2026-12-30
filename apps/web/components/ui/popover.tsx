import {
  PopoverClose as UiPopoverClose,
  PopoverContent as UiPopoverContent,
  PopoverDescription as UiPopoverDescription,
  PopoverTitle as UiPopoverTitle,
  PopoverTrigger as UiPopoverTrigger,
} from '@ui-sdk/react/popover';
import type { ComponentProps } from 'react';
import { type ButtonSize, type ButtonTone, buttonClass } from './button';
import { popupSurface } from './surface';

/**
 * ボタンや押した所のそばに開く小さな面（読む画面の表示の調整、内部リンクの下見）。ページの操作は止めず（読みながら変えた結果を見られる）、
 * 開くと中の最初の項目へフォーカスを移し、Esc か外を押すと閉じてトリガーへフォーカスを戻す
 */
export { Popover } from '@ui-sdk/react/popover';

type Look = { tone?: ButtonTone; size?: ButtonSize };

export function PopoverTrigger({
  tone,
  size,
  ...props
}: Omit<ComponentProps<typeof UiPopoverTrigger>, 'className'> & Look) {
  return <UiPopoverTrigger focusableWhenDisabled className={buttonClass(tone, size)} {...props} />;
}

/** 文字のままの操作（履歴など）と並べるトリガー。隣と同じ見た目を className で渡す */
export function PopoverTextTrigger(
  props: ComponentProps<typeof UiPopoverTrigger> & { className: string },
) {
  return <UiPopoverTrigger {...props} />;
}

/** 浮くものなので影を付ける */
export function PopoverContent(props: Omit<ComponentProps<typeof UiPopoverContent>, 'className'>) {
  return (
    <UiPopoverContent
      className={`${popupSurface} grid w-84 grid-cols-[minmax(0,1fr)] gap-3 p-4 text-start text-body whitespace-normal shadow-md outline-none`}
      {...props}
    />
  );
}

export function PopoverTitle(props: Omit<ComponentProps<typeof UiPopoverTitle>, 'className'>) {
  return <UiPopoverTitle className="m-0 wrap-anywhere text-lead" {...props} />;
}

export function PopoverDescription(
  props: Omit<ComponentProps<typeof UiPopoverDescription>, 'className'>,
) {
  return <UiPopoverDescription className="m-0 text-meta text-muted" {...props} />;
}

export function PopoverClose({
  tone,
  size,
  ...props
}: Omit<ComponentProps<typeof UiPopoverClose>, 'className'> & Look) {
  return (
    <UiPopoverClose
      className={`${buttonClass(tone, size)} forced-colors:aria-pressed:contrast-selected`}
      {...props}
    />
  );
}
