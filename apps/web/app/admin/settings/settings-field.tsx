import type { ComponentProps } from 'react';
import { Input } from '../../../components/ui/input';
import { RowItem } from '../../settings/row-item';

/** 1 行の文字を書く項目 */
export function SettingsField({
  label,
  help,
  guide,
  ...input
}: Omit<ComponentProps<typeof RowItem>, 'children'> & {
  name: string;
  type?: 'password';
} & Pick<
    ComponentProps<typeof Input>,
    'defaultValue' | 'inputMode' | 'placeholder' | 'value' | 'maxLength' | 'onChange'
  >) {
  return (
    <RowItem label={label} help={help} guide={guide}>
      <Input
        // 管理者が自分のアカウントのために保存したものを、ブラウザーに入れさせない
        autoComplete={input.type === 'password' ? 'new-password' : 'off'}
        autoCapitalize="none"
        spellCheck={false}
        {...input}
      />
    </RowItem>
  );
}
