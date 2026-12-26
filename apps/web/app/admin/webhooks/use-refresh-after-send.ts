'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef } from 'react';

/** ジョブ処理が送り終えるのを待つ時間（ミリ秒）。1 秒おきに送るので、ふつうはこのあいだに結果が出る */
const SEND_WAIT_MS = 3000;

/**
 * 送り先を足すか再送したあとに、一覧を読み直す。すぐに 1 回と、送った結果（届いたか）が出るころにもう 1 回。
 * 手で開き直すと、一度しか見せない署名の値が消えるため
 */
export function useRefreshAfterSend(): () => void {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return useCallback(() => {
    router.refresh();
    clearTimeout(timer.current);
    timer.current = setTimeout(() => router.refresh(), SEND_WAIT_MS);
  }, [router]);
}
