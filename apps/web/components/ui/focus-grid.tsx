'use client';

import { createRovingFocus, definePrimitive, selects, spatialMove } from '@ui-sdk/core';
import { type PartProps, usePart, usePrimitive } from '@ui-sdk/react/primitive';

type GridState = { focused: string | null };
type GridItem = { value: string };

const nearest = spatialMove();

const focusGrid = definePrimitive({
  name: 'focus-grid',
  state: (): GridState => ({ focused: null }),
  api: (context) => ({
    roving: createRovingFocus<GridState, GridItem>(context, {
      slot: 'item',
      key: 'focused',
      // 端で押した矢印は受けたことにして、外側の面が送られないようにする
      move: (event, group) =>
        nearest(event, group) ??
        (event.key.startsWith('Arrow') && !event.ctrlKey && !event.metaKey
          ? group.from.key
          : undefined),
    }),
  }),
  slots: (slot) => ({
    root: slot({}),
    item: slot<GridItem>({
      props: { value: 'string' },
      selects: selects({ focused: ({ key }) => [key, null] }),
      attrs: (state, part) => ({ tabindex: part.api.roving.tabIndex(state, part) }),
      on: { keydown: (event, { el, api }) => el && api.roving.keydown(event, el) },
      bind: (el, part) => part.api.roving.bind(el, part),
    }),
  }),
});

/**
 * 折り返して並べる、たくさんのボタンの一覧（ul）。Tab では 1 つにだけ止まり、中は矢印のキーで見えている並びのとおりに移る
 * （列の数が幅で変わっても、上下は上下の項目へ移る）。項目は li の中の FocusGridItem
 */
export function FocusGrid(props: PartProps<'ul'>) {
  return usePart(usePrimitive(focusGrid, {}), 'root', {}, props, 'ul');
}

/** FocusGrid の 1 項目。value は一覧の中で重ならない値。render にボタンの部品を渡す */
export function FocusGridItem({ value, ...props }: GridItem & Omit<PartProps<'button'>, 'value'>) {
  return usePart(focusGrid, 'item', { value }, props, 'button');
}
