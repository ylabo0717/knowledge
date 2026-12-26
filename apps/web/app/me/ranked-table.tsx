'use client';

import { useTranslations } from 'next-intl';
import { type ReactNode, useId, useState } from 'react';
import { Button } from '../../components/ui/button';
import { ArrowDownIcon, ArrowUpIcon } from '../../components/ui/icons';
import { ScrollArea } from '../scroll-area';
import { table } from '../styles';

/** 上位の行（top）だけを出し、残り（rest）は押したときに同じ表の下へ続ける。残りがなければボタンを出さない */
export function RankedTable({
  label,
  head,
  top,
  rest,
}: {
  label: string;
  head: ReactNode;
  top: ReactNode;
  rest: { count: number; rows: ReactNode } | null;
}) {
  const t = useTranslations('RankedTable');
  const [open, setOpen] = useState(false);
  const restId = useId();
  return (
    <>
      <ScrollArea label={label}>
        <table className={table}>
          {head}
          <tbody>{top}</tbody>
          {rest && (
            <tbody id={restId} hidden={!open}>
              {rest.rows}
            </tbody>
          )}
        </table>
      </ScrollArea>
      {rest && (
        <Button
          size="small"
          className="mt-3"
          aria-expanded={open}
          aria-controls={restId}
          onClick={() => setOpen(!open)}
        >
          {open ? <ArrowUpIcon /> : <ArrowDownIcon />}
          {open ? t('close') : t('open', { count: rest.count })}
        </Button>
      )}
    </>
  );
}
