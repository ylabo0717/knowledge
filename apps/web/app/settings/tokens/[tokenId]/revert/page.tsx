import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { ClientMessages } from '../../../../../i18n/client-messages';
import { forPage, serverApi } from '../../../../../lib/api-server';
import { headingTitle } from '../../../../../lib/page-title';
import {
  REVERT_PERIODS,
  type RevertPeriod,
  revertPath,
  revertPeriod,
  revertSince,
} from '../../../../../lib/token-writes';
import { SkeletonWhenSlow } from '../../../../skeleton-when-slow';
import { actionLink } from '../../../../styles';
import { RevertWrites } from './revert-writes';

type Props = {
  params: Promise<{ tokenId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export const generateMetadata = headingTitle('RevertTokenWrites');

/**
 * トークン（AI やスクリプト）の書き込みをまとめて戻す。期間を選び、どのノートがどうなるかを見てから戻す。
 * 失効したトークンでも開ける。ログインが要る
 */
export default function RevertTokenWritesPage(props: Props) {
  const t = useTranslations('RevertTokenWrites');
  return (
    // 登録を解く前に始まっていたエージェントの操作の結果にも、この画面の部品を出さない
    <main data-agent-hidden="" data-layout="list">
      <p className="mt-0">
        <Link href="/settings/tokens" className={actionLink}>
          {t('back')}
        </Link>
      </p>
      <h1>{t('title')}</h1>
      <SkeletonWhenSlow kind="list" content={Writes(props)} />
    </main>
  );
}

async function Writes({ params, searchParams }: Props) {
  const t = await getTranslations('RevertTokenWrites');
  const { tokenId } = await params;
  const period = revertPeriod((await searchParams).period);
  const since = revertSince(period, new Date());
  const api = await serverApi();
  const { tokenName, notes } = await forPage(
    revertPath(tokenId, period),
    api.me.tokens.writes({ tokenId, since: since ?? undefined }),
  );
  return (
    <>
      <p>{t('guide', { name: tokenName })}</p>
      <Periods tokenId={tokenId} current={period} />
      <ClientMessages names={['RevertWrites']}>
        <RevertWrites key={period} tokenId={tokenId} since={since} notes={notes} none={t('none')} />
      </ClientMessages>
    </>
  );
}

function Periods({ tokenId, current }: { tokenId: string; current: RevertPeriod }) {
  const t = useTranslations('RevertTokenWrites');
  return (
    <nav aria-label={t('periods')} className="mb-4 flex flex-wrap gap-x-4 gap-y-1">
      {REVERT_PERIODS.map((period) => (
        <Link
          key={period}
          href={revertPath(tokenId, period)}
          scroll={false}
          aria-current={period === current ? 'page' : undefined}
          className={`${actionLink} ${period === current ? 'font-semibold text-fg no-underline' : ''}`}
        >
          {t(`period.${period}`)}
        </Link>
      ))}
    </nav>
  );
}
