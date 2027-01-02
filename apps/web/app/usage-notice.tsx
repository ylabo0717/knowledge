import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { UsageRecordSettings } from '../lib/api';
import { textLink } from './styles';

/** 出す画面ごとの形。初回の画面は小さな面に収め、書きかけを残すため全文を新しいタブで開く。「このサイトについて」では、案内のほかの節と同じ大きさにそろえる */
const places = {
  welcome: {
    section: 'mb-2 border-border border-t pt-5',
    heading: 'm-0 text-body',
    text: 'my-2',
    link: { target: '_blank', rel: 'noopener' },
  },
  about: { section: 'note-body mt-14', heading: undefined, text: undefined, link: {} },
};

/**
 * 利用状況を記録していることの要点（目的、記録するもの、誰に見えるか）と、全文（/usage-records）へのリンク。
 * 記録される人がリンクを開かなくても分かるよう、使い始める前と「このサイトについて」で、画面にそのまま出す。文は、いまの残し方のとおりに書く
 */
export function UsageNotice({
  settings,
  place,
}: {
  /** いまの残し方。読み込めなければ null で、残し方によらないことだけを書く */
  settings: Pick<UsageRecordSettings, 'keepSearchWords'> | null;
  place: keyof typeof places;
}) {
  const t = useTranslations('UsageNotice');
  const tRecords = useTranslations('UsageRecords');
  const { section, heading, text, link } = places[place];
  return (
    <section aria-labelledby="usage-notice" className={section}>
      <h2 id="usage-notice" className={heading}>
        {t('title')}
      </h2>
      {settings === null ? (
        <p className={text}>{tRecords('lead')}</p>
      ) : (
        <>
          <p className={text}>
            {t(settings.keepSearchWords ? 'collected' : 'collectedWithoutWords')}
          </p>
          <p className={text}>{t(settings.keepSearchWords ? 'readers' : 'readersWithoutWords')}</p>
        </>
      )}
      <p className={text}>
        <Link href="/usage-records" className={textLink} {...link}>
          {t('more')}
        </Link>
      </p>
    </section>
  );
}
