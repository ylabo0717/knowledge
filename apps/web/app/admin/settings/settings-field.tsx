import { type ComponentProps, type ReactNode, useId } from 'react';
import { Field, FieldLabel } from '../../../components/ui/field';
import { Input } from '../../../components/ui/input';
import { hint } from '../../styles';

/** 管理画面の設定のフォームの、1 行の欄と説明 */
export function SettingsField({
  label,
  guide,
  ...input
}: {
  label: string;
  guide?: ReactNode;
  name: string;
  type?: 'password';
} & Pick<ComponentProps<typeof Input>, 'defaultValue' | 'inputMode' | 'placeholder'>) {
  const guideId = useId();
  return (
    <>
      <Field>
        <FieldLabel>{label}</FieldLabel>
        <Input
          // 管理者が自分のアカウントのために保存したものを、ブラウザーに入れさせない
          autoComplete={input.type === 'password' ? 'new-password' : 'off'}
          autoCapitalize="none"
          spellCheck={false}
          aria-describedby={guide ? guideId : undefined}
          {...input}
        />
      </Field>
      {guide && (
        <p id={guideId} className={`${hint} m-0`}>
          {guide}
        </p>
      )}
    </>
  );
}
