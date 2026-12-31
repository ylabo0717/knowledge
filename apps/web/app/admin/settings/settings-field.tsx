import type { ComponentProps, ReactNode } from 'react';
import { FieldDescription, FieldLabel, RowField } from '../../../components/ui/field';
import { Input } from '../../../components/ui/input';
import { ItemName } from '../../settings/item-name';
import { hint } from '../../styles';

/**
 * 管理画面の設定のフォームの 1 項目。欄（children）の下に、入力の形と、元に戻せない結果や使えなくなることだけを出す（guide）。
 * ほかの説明は名前の横の「?」に入れる（help）
 */
export function SettingsItem({
  label,
  help,
  guide,
  children,
}: {
  label: string;
  help?: string | undefined;
  guide?: ReactNode;
  children: ReactNode;
}) {
  return (
    <RowField>
      <ItemName label={label} help={help}>
        <FieldLabel className="font-bold">{label}</FieldLabel>
      </ItemName>
      <div className="grid min-w-0 grid-cols-1 gap-1">
        {children}
        {guide && <FieldDescription className={`${hint} m-0`}>{guide}</FieldDescription>}
      </div>
    </RowField>
  );
}

/** 1 行の文字を書く項目 */
export function SettingsField({
  label,
  help,
  guide,
  ...input
}: Omit<ComponentProps<typeof SettingsItem>, 'children'> & {
  name: string;
  type?: 'password';
} & Pick<ComponentProps<typeof Input>, 'defaultValue' | 'inputMode' | 'placeholder'>) {
  return (
    <SettingsItem label={label} help={help} guide={guide}>
      <Input
        // 管理者が自分のアカウントのために保存したものを、ブラウザーに入れさせない
        autoComplete={input.type === 'password' ? 'new-password' : 'off'}
        autoCapitalize="none"
        spellCheck={false}
        {...input}
      />
    </SettingsItem>
  );
}
