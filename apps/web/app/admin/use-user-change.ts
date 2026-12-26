import { isDefinedError, safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import type { AdminUser } from '../../lib/api';
import { useApiErrorMessage } from '../../lib/api-error-message';
import { requestFailure } from '../../lib/request-failure';
import { useFocusWhenGone } from '../../lib/use-focus-when-gone';
import { useReportRefusal } from './refusal-notice';

/**
 * ユーザーの一覧の行の変更。済んだら一覧を読み直す。届かないなどの失敗は error で返し（行に出す）、サーバーが断ったわけは一覧の上に出す。
 * 承認や却下をすると続きのページへ移り、絞り込んでいると一覧から消えることがあるので、行が消えたらフォーカスを一覧の見出し（headingId）へ移す
 */
export function useUserChange(user: AdminUser, headingId: string) {
  const t = useTranslations('RefusalNotice');
  const errorMessage = useApiErrorMessage();
  const router = useRouter();
  const gone = useFocusWhenGone(headingId);
  const reportRefusal = useReportRefusal();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  /** change で変える。failed は、断られたわけの分からないときの文 */
  async function run(change: () => Promise<unknown>, failed: string) {
    setError(null);
    setDone(false);
    reportRefusal(null);
    const result = await safe(change());
    if (result.error !== null) {
      const reason = errorMessage(result.error, failed);
      if (!isDefinedError(result.error)) {
        // 応答が届かなければ済んでいるかもしれないので、できなかったとは言わない。つながらないときに一覧を読み直すと画面ごと失うので、読み直しは頼む
        setError(requestFailure(result.error, t('unsettled'), () => reason).message);
        return;
      }
      // サーバーが断ったなら、一覧を開いたあとにほかの管理者が変えているので、いまの状態を出す
      reportRefusal({ user, reason });
    } else {
      setDone(true);
    }
    gone();
    router.refresh();
  }
  return { error, done, run };
}
