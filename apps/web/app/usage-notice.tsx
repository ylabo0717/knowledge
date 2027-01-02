import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { UsageRecordSettings } from '../lib/api';
import { textLink } from './styles';

/**
 * 利用状況を記録していることの要点（目的、記録するもの、誰に見えるか）と、全文（/usage-records）へのリンク。
 * 記録される人がリンクを開かなくても分かるよう、使い始める前と「このサイトについて」で、画面にそのまま出す。文は、いまの残し方のとおりに書く
 */
export function UsageNotice({
  settings: { keepSearchWords },
  newTab = false,
}: {
  settings: UsageRecordSettings;
  /** 入力の途中の画面では、書きかけを残すため、全文を新しいタブで開く */
  newTab?: boolean;
}) {
  const t = useTranslations('UsageNotice');
  return (
    <section aria-labelledby="usage-notice" className="border-border border-t pt-5">
      <h2 id="usage-notice" className="m-0 text-body">
        {t('title')}
      </h2>
      <p className="my-2">{t(keepSearchWords ? 'collected' : 'collectedWithoutWords')}</p>
      <p className="my-2">{t(keepSearchWords ? 'readers' : 'readersWithoutWords')}</p>
      <p className="m-0">
        <Link
          href="/usage-records"
          className={textLink}
          {...(newTab && { target: '_blank', rel: 'noopener' })}
        >
          {t('more')}
        </Link>
      </p>
    </section>
  );
}
