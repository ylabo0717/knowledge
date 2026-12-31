import {
  ComboboxContent as UiComboboxContent,
  ComboboxEmpty as UiComboboxEmpty,
  ComboboxInput as UiComboboxInput,
  ComboboxItem as UiComboboxItem,
  ComboboxList as UiComboboxList,
  ComboboxStatus as UiComboboxStatus,
} from '@ui-sdk/react/combobox';
import type { ComponentProps } from 'react';
import { popupSurface } from './surface';

/** 候補をサーバーから読む（入力が止まるまで待ち、日本語の変換中は読まず、古い応答を捨てる） */
export { useAsyncOptions } from '@ui-sdk/react/async-options';

/**
 * 打った文字で候補を絞り、1 つを選んで値にする欄（検索の結果のページの書いた人・タグ）。フォームは選んだ値を name で送り、打った文字は送らない。
 * 候補はサーバーから useAsyncOptions で読み、Combobox の filter は false にする。
 * 選ばずに離れると選んでいた名前に戻り、文字を消すと選んでいたものを外す
 */
export { Combobox } from '@ui-sdk/react/combobox';

export function ComboboxInput({
  className,
  ...props
}: Omit<ComponentProps<typeof UiComboboxInput>, 'className'> & {
  /** 並べ方（幅など）。見た目は入力欄（Input）にそろえる */
  className?: string;
}) {
  return (
    <UiComboboxInput
      className={`box-border min-h-10 rounded-control border-[1.5px] border-border bg-bg px-3 py-1 hover:border-border-strong focus:border-accent focus:outline-hidden focus:ring-3 focus:ring-accent/20 ${className ?? ''}`}
      {...props}
    />
  );
}

/** 浮くものなので影を付ける。欄の幅に合わせる。打つ前や選んだあとなど、中身がない間は枠も出さない */
export function ComboboxContent(
  props: Omit<ComponentProps<typeof UiComboboxContent>, 'className'>,
) {
  return (
    <UiComboboxContent
      className={`${popupSurface} grid w-(--anchor-width) min-w-60 not-has-[:not(:empty)]:hidden p-1.5 shadow-lg`}
      {...props}
    />
  );
}

export function ComboboxList(props: Omit<ComponentProps<typeof UiComboboxList>, 'className'>) {
  return <UiComboboxList className="grid" {...props} />;
}

export function ComboboxItem(props: Omit<ComponentProps<typeof UiComboboxItem>, 'className'>) {
  return (
    <UiComboboxItem
      className="flex cursor-default items-center gap-2 rounded-control px-3 py-2 data-highlighted:bg-subtle-bg forced-colors:data-highlighted:contrast-outline data-selected:font-semibold"
      {...props}
    />
  );
}

/** 候補がないときの案内 */
export function ComboboxEmpty(props: Omit<ComponentProps<typeof UiComboboxEmpty>, 'className'>) {
  return <UiComboboxEmpty className="px-2 py-1 text-meta text-muted empty:hidden" {...props} />;
}

/** 候補の数や、読み込めなかったことを知らせる。変わると読み上げる */
export function ComboboxStatus(props: Omit<ComponentProps<typeof UiComboboxStatus>, 'className'>) {
  return <UiComboboxStatus className="px-2 text-meta text-muted empty:hidden" {...props} />;
}
