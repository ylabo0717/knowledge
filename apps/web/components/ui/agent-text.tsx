'use client';

import { type ChangeDetails, createChange, definePrimitive } from '@ui-sdk/core';
import { usePart, usePrimitive } from '@ui-sdk/react/primitive';
import type { ReactNode } from 'react';

type AgentTextOptions = {
  value?: string;
  onValueChange?: (value: string, details: ChangeDetails<'imperative'>) => void;
};

/**
 * UI SDK にない文字の入力欄（CodeMirror のエディターなど）を、エージェントから読んで書き換えられるようにする窓口。
 * 人の入力は中の部品が受け、ここは値を見せるのと、エージェントの書き換えを onValueChange で中の部品に渡すだけ
 */
const agentText = definePrimitive({
  name: 'agent-text',
  options: { value: 'string', onValueChange: 'callback' },
  controlled: ['value'],
  state: (options: AgentTextOptions) => ({ value: options.value ?? '' }),
  sync: (options) => (options.value === undefined ? {} : { value: options.value }),
  api: (context) => {
    const change = createChange(context);
    return {
      setValue: (value: string) => change('value', value, { reason: 'imperative' }),
      append: (text: string) =>
        change('value', context.store.get().value + text, { reason: 'imperative' }),
    };
  },
  slots: (slot) => ({ root: slot({ attrs: () => ({ role: 'group' }) }) }),
  agent: { actions: ['setValue', 'append'] },
});

/** 中の部品を包む。value は中の部品のいまの値、label はエージェントがこの欄を指す名前 */
export function AgentText({
  label,
  value,
  onAgentChange,
  children,
}: {
  label: string;
  value: string;
  /** エージェントが書き換えた。中の部品に入れ、その値を value で返す。断るときは誤りを投げる（エージェントにはその手順の誤りとして返る） */
  onAgentChange: (value: string) => void;
  children: ReactNode;
}) {
  const handle = usePrimitive(agentText, { value, onValueChange: (next) => onAgentChange(next) });
  return usePart(handle, 'root', {}, { 'aria-label': label, children }, 'div');
}
