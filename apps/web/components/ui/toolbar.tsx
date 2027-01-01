import { Toggle as UiToggle } from '@ui-sdk/react/toggle';
import {
  createToolbarController,
  type ToolbarController,
  Toolbar as UiToolbar,
  ToolbarButton as UiToolbarButton,
} from '@ui-sdk/react/toolbar';
import type { ComponentProps } from 'react';
import { press } from './button';

export { createToolbarController, type ToolbarController };

/**
 * ボタンを並べ、矢印のキーで移る小さな面。文字や画像の上に浮かせて出すので影を付ける（文字を選んだときの書式と、画像の編集の道具）。
 * ふだんは 1 列で、wrap を付けると狭い画面で折り返す
 */
export function Toolbar({
  wrap = false,
  ...props
}: Omit<ComponentProps<typeof UiToolbar>, 'className'> & {
  /** 狭い画面で 1 列に入らなければ、折り返す */
  wrap?: boolean;
}) {
  return (
    <UiToolbar
      className={`flex gap-0.5 border border-border bg-bg p-1 text-meta text-fg shadow-md ${wrap ? 'flex-wrap rounded-full max-md:rounded-card' : 'rounded-full'}`}
      {...props}
    />
  );
}

const itemClass = `inline-flex cursor-pointer items-center gap-1 rounded-full border-0 bg-transparent px-2.5 py-1 font-semibold text-fg hover:bg-subtle-bg focus-visible:outline-2 focus-visible:outline-accent data-disabled:cursor-default data-disabled:opacity-60 ${press}`;

export function ToolbarButton(props: Omit<ComponentProps<typeof UiToolbarButton>, 'className'>) {
  return <UiToolbarButton className={itemClass} {...props} />;
}

/** ツールバーの中の、押したままになるボタン（ツールバーの矢印のキーの移動に加わる）。押している間は強調の色にする */
export function ToolbarToggle(props: Omit<ComponentProps<typeof UiToggle>, 'className'>) {
  return (
    <UiToggle
      className={`${itemClass} data-pressed:bg-accent-soft data-pressed:text-accent forced-colors:data-pressed:contrast-selected`}
      {...props}
    />
  );
}
