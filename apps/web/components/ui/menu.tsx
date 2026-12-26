import {
  MenuContent as UiMenuContent,
  MenuItem as UiMenuItem,
  MenuSeparator as UiMenuSeparator,
} from '@ui-sdk/react/menu';
import Link from 'next/link';
import type { ComponentProps, ReactNode } from 'react';
import { popupSurface } from './surface';

export { Menu, MenuTrigger } from '@ui-sdk/react/menu';

/** ボタンから開く一覧の面。浮くものなので影を付ける */
export function MenuContent(props: Omit<ComponentProps<typeof UiMenuContent>, 'className'>) {
  return (
    <UiMenuContent className={`${popupSurface} w-84 p-1.5 shadow-lg outline-none`} {...props} />
  );
}

const item = 'block rounded-control px-3 py-2 outline-none';

/** 項目の名前の左にアイコンを並べる。並ぶ項目の名前がそろうよう、色は控えめにする */
function WithIcon({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  if (icon === undefined) return children;
  return (
    <span className="flex items-center gap-2.5">
      <span className="flex text-muted">{icon}</span>
      {children}
    </span>
  );
}

/** ほかのページへ移る項目。押しても Enter でも、リンクと同じく移る */
export function MenuLinkItem({
  href,
  icon,
  children,
}: {
  href: string;
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <UiMenuItem
      render={<Link href={href} />}
      className={`${item} cursor-pointer text-fg no-underline hover:no-underline data-highlighted:bg-subtle-bg forced-colors:data-highlighted:contrast-outline`}
    >
      <WithIcon icon={icon}>{children}</WithIcon>
    </UiMenuItem>
  );
}

/**
 * その場で何かをする項目（見出しへ移るなど）。押しても Enter でも onSelect を呼び、メニューを閉じる。
 * hiddenFromAgents を付けると、ブラウザーの AI エージェントに出さない（data-agent-hidden）
 */
export function MenuActionItem({
  onSelect,
  disabled,
  hiddenFromAgents,
  icon,
  children,
}: {
  onSelect: () => void;
  disabled?: boolean;
  hiddenFromAgents?: boolean;
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <UiMenuItem
      onSelect={onSelect}
      disabled={disabled}
      data-agent-hidden={hiddenFromAgents ? '' : undefined}
      className={`${item} cursor-pointer text-fg data-highlighted:bg-subtle-bg forced-colors:data-highlighted:contrast-outline`}
    >
      <WithIcon icon={icon}>{children}</WithIcon>
    </UiMenuItem>
  );
}

/** 選べない項目（読み込み中、何もないとき）。メニューの中の文として読み上げる */
export function MenuNote({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <UiMenuItem
      disabled
      aria-label={label}
      className={`${item} cursor-default text-meta text-muted`}
    >
      {children}
    </UiMenuItem>
  );
}

export function MenuSeparator() {
  return <UiMenuSeparator className="mx-1 my-1 h-px bg-border" />;
}
