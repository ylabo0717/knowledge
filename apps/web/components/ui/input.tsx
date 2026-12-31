import { Input as UiInput } from '@ui-sdk/react/input';
import type { ComponentProps } from 'react';

const box =
  'rounded-control border-[1.5px] border-border bg-bg box-border min-h-10 px-3 py-1 hover:border-border-strong focus:border-accent focus:outline-hidden focus:ring-3 focus:ring-accent/20';

export function Input({
  className,
  ...props
}: Omit<ComponentProps<typeof UiInput>, 'className'> & {
  /** 並べ方（幅など） */
  className?: string;
}) {
  return <UiInput className={`${box} ${className ?? ''}`} {...props} />;
}
