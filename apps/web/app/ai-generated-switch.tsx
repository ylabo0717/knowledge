import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { CheckIcon } from '../components/ui/icons';
import { linkButton } from './styles';

/**
 * トップと検索の結果で、AI 生成のノートを除くかの切り替え。hidden はいま除いているか、href は切り替えた先（条件が変わると並びが変わるので、先頭のページ）。
 * 見た目は通知の絞り込み（notifications/page.tsx）と同じボタンで、除いている間は塗ってチェックを付ける。
 * 端末には覚えさせず URL で持つ。覚えると、ノートが並ばない理由に気づけないまま見落とすため
 */
export function AiGeneratedSwitch({ hidden, href }: { hidden: boolean; href: string }) {
  const t = useTranslations('SearchConditions');
  return (
    <Link
      href={href}
      aria-current={hidden ? 'true' : undefined}
      title={t('hideAiGeneratedHint', { hidden: hidden ? 'yes' : 'no' })}
      className={linkButton(hidden ? 'primary' : 'default', 'small')}
    >
      {hidden && <CheckIcon />}
      {t('hideAiGenerated')}
    </Link>
  );
}
