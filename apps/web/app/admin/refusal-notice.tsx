'use client';

import { useTranslations } from 'next-intl';
import { createContext, type ReactNode, useContext, useState } from 'react';
import type { AdminUser } from '../../lib/api';
import { Failure } from '../failure-message';

type Refusal = { user: AdminUser; reason: string };

const ReportRefusal = createContext<(refusal: Refusal | null) => void>(() => {});

/**
 * ユーザーの操作をサーバーが断ったわけを、一覧の上に出す。断るのは、一覧を開いたあとにほかの管理者が変えていたとき。
 * 読み直した一覧では、行が続きのページへ移るか、絞り込みから外れることがあり、行に出したわけは行と一緒に消えてしまうため。
 * 応答を待つ間に続けて操作した人も断られたら、人ごとに並べる（同じ人なら、あとのわけに替える）
 */
export function RefusalNotice({ children }: { children: ReactNode }) {
  const t = useTranslations('RefusalNotice');
  const [refusals, setRefusals] = useState<Refusal[]>([]);
  const report = (refusal: Refusal | null) =>
    setRefusals((shown) =>
      refusal === null ? [] : [...shown.filter(({ user }) => user.id !== refusal.user.id), refusal],
    );
  return (
    <ReportRefusal value={report}>
      {refusals.map(({ user: { id, displayName, handle }, reason }) => (
        <Failure key={id}>{t('refused', { displayName, handle, reason })}</Failure>
      ))}
      {children}
    </ReportRefusal>
  );
}

/** 一覧の上に断られたわけを出す関数を返す。次の操作を始めるときに null を渡して消す */
export const useReportRefusal = () => useContext(ReportRefusal);
