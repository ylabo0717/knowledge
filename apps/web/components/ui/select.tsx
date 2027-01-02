'use client';

import {
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Select as UiSelect,
} from '@ui-sdk/react/select';
import { fieldFrame, fieldRow, popupSurface } from './surface';

interface SelectItemData<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
}

/**
 * 一覧から 1 つを選ぶ欄。名前は Field の FieldLabel から付く。Field の外で使うなら aria-labelledby で付ける。
 * items は root にも渡し、一覧を開く前（サーバーでの描画を含む）から選んだものの名前を出す
 */
export function Select<T extends string>({
  items,
  name,
  defaultValue,
  value,
  onValueChange,
  disabled,
  'aria-labelledby': labelledBy,
  'aria-describedby': describedBy,
}: {
  items: SelectItemData<T>[];
  /** フォームで送るときの名前と、初めの値 */
  name?: string;
  defaultValue?: T;
  /** 選んだらその場で保存するときなど、フォームで送らないときの値 */
  value?: T;
  onValueChange?: (value: T) => void;
  disabled?: boolean;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
}) {
  return (
    <UiSelect
      items={items}
      name={name}
      defaultValue={defaultValue}
      value={value}
      disabled={disabled}
      onValueChange={(next) => next !== null && onValueChange?.(next)}
    >
      <SelectTrigger
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        className={`${fieldFrame} ${fieldRow} flex cursor-default items-center justify-between gap-2 pr-2 pl-3 text-left leading-[normal] text-fg data-disabled:opacity-60`}
      >
        <SelectValue />
        <svg aria-hidden="true" viewBox="0 0 12 12" className="size-3 shrink-0">
          <path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="2" />
        </svg>
      </SelectTrigger>
      <SelectContent className={`${popupSurface} min-w-(--anchor-width) p-1.5 shadow-lg`}>
        {items.map((item) => (
          <SelectItem
            key={item.value}
            value={item.value}
            disabled={item.disabled}
            className="cursor-default data-disabled:opacity-60 rounded-control px-3 py-2 data-highlighted:bg-subtle-bg forced-colors:data-highlighted:contrast-outline data-selected:font-semibold"
          >
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </UiSelect>
  );
}
