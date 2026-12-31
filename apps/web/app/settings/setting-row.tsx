import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { labeledRow } from '../../components/ui/field';
import { HelpTip } from '../../components/ui/tooltip';

/** 設定の 1 項目。広い画面では左に名前、右に中身を置く。見れば分からない説明（help）は、名前の横の「?」に入れる */
export function SettingRow({
  id,
  label,
  help,
  children,
}: {
  /** 見出しの id。メールやほかの画面から、この項目を開く URL（#id）にも使う */
  id: string;
  label: string;
  help?: string;
  children: ReactNode;
}) {
  const t = useTranslations('Settings');
  return (
    <section aria-labelledby={id} className={labeledRow}>
      <div className="flex items-center gap-1">
        <h3 id={id} className="m-0 text-body">
          {label}
        </h3>
        {help !== undefined && <HelpTip label={t('help', { label })}>{help}</HelpTip>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}
