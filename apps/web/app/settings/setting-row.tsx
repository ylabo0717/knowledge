import type { ReactNode } from 'react';
import { labeledRow } from '../../components/ui/field';
import { ItemName } from './item-name';

/** 設定の 1 項目。広い画面では左に名前、右に中身を置く */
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
  return (
    <section aria-labelledby={id} className={labeledRow}>
      <ItemName label={label} help={help}>
        <h3 id={id} className="m-0 text-body">
          {label}
        </h3>
      </ItemName>
      <div className="min-w-0">{children}</div>
    </section>
  );
}
