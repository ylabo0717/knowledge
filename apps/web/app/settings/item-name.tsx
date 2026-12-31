import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { HelpTip } from '../../components/ui/tooltip';

/** 設定の項目の名前（children）。見れば分からない説明（help）は、横の「?」に入れる */
export function ItemName({
  label,
  help,
  children,
}: {
  /** 「?」の名前に使う、項目の名前 */
  label: string;
  help?: string | undefined;
  children: ReactNode;
}) {
  const t = useTranslations('Common');
  return (
    <div className="flex items-center gap-1 [word-break:auto-phrase]">
      {children}
      {help !== undefined && <HelpTip label={t('help', { label })}>{help}</HelpTip>}
    </div>
  );
}
