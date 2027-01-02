import { TabsList as UiTabsList, TabsTab as UiTabsTab } from '@ui-sdk/react/tabs';
import type { ComponentProps } from 'react';
import { segments } from './surface';

export { Tabs, TabsPanel } from '@ui-sdk/react/tabs';

/** ひと続きの切り替え。選んでいるタブだけを地の色で浮かせる（書く画面の「書く｜プレビュー」） */
export function TabsList(props: Omit<ComponentProps<typeof UiTabsList>, 'className'>) {
  return <UiTabsList className={segments} {...props} />;
}

/** iconOnly は絵だけのタブ（名前は aria-label で付ける）。たくさん並べられるよう幅を詰める。narrow は、並べた行（@container）が狭いときだけ絵にするタブ */
export function TabsTab({
  iconOnly = false,
  ...props
}: Omit<ComponentProps<typeof UiTabsTab>, 'className'> & { iconOnly?: boolean | 'narrow' }) {
  return (
    <UiTabsTab
      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-transparent bg-transparent ${iconOnly === true ? 'px-2.5' : 'px-3.5'} ${iconOnly === 'narrow' ? '@max-2xl:px-2.5' : ''} py-0.5 font-bold text-muted hover:text-fg data-disabled:cursor-default data-disabled:opacity-60 data-selected:border-border data-selected:bg-bg data-selected:text-fg forced-colors:data-selected:contrast-selected`}
      {...props}
    />
  );
}
