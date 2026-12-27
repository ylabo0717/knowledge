import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { CheckIcon } from '../components/ui/icons';
import { touchTarget } from './styles';

/**
 * トップと検索の結果で、AI 生成のノートを除くかの切り替え。hidden はいま除いているか、href は切り替えた先（条件が変わると並びが変わるので、先頭のページ）。
 * 並びの隣の「どの一覧か」の札と取り違えないよう枠を付け、除いている間はチェックを付ける。
 * 端末には覚えさせず URL で持つ。覚えると、ノートが並ばない理由に気づけないまま見落とすため
 */
export function AiGeneratedSwitch({ hidden, href }: { hidden: boolean; href: string }) {
  const t = useTranslations('SearchConditions');
  return (
    <Link
      href={href}
      aria-current={hidden ? 'true' : undefined}
      title={t('hideAiGeneratedHint', { hidden: hidden ? 'yes' : 'no' })}
      className={`inline-flex items-center gap-1 rounded-full border border-border px-3 py-1 text-meta no-underline transition-colors hover:no-underline ${touchTarget} ${
        hidden
          ? 'bg-accent-soft font-bold text-accent forced-colors:contrast-selected'
          : 'bg-bg text-muted hover:text-fg'
      }`}
    >
      {hidden && <CheckIcon />}
      {t('hideAiGenerated')}
    </Link>
  );
}
