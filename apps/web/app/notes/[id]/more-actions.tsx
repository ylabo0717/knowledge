'use client';

import { type ReactNode, useId, useState } from 'react';
import { ChevronDownIcon } from '../../../components/ui/icons';
import { actionButton } from '../../styles';

/**
 * 読む画面の題の下の操作（履歴・Markdown・ミュートなど）。狭い画面では指で押せる高さのまま何行にも折り返して本文を押し下げるので、
 * 「その他の操作」にたたみ、押すとその下に並べる。広い画面ではいつも並べる
 */
export function MoreActions({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className={`${actionButton} sm:hidden`}
      >
        {label}
        <ChevronDownIcon className={open ? 'rotate-180' : undefined} />
      </button>
      <div
        id={id}
        className={`flex-wrap items-center justify-center gap-x-3 gap-y-1 sm:contents ${open ? 'flex basis-full' : 'hidden'}`}
      >
        {children}
      </div>
    </>
  );
}
