'use client';

import { useRouter } from 'next/navigation';
import {
  type Messages,
  NextIntlClientProvider,
  useLocale,
  useMessages,
  useTimeZone,
} from 'next-intl';
import { type ReactNode, useEffect, useMemo } from 'react';

/** 外枠を読み直した時間帯。1 つのページに何度も使う（一覧の行ごと）ので、そのうちの 1 つだけが読み直す */
let refreshedFor: string | undefined;

/**
 * 外側の ClientMessages が渡した文言に、messages を足す。同じ文言を画面の HTML に 2 回入れないよう、足す分だけを受け取る。
 * timeZone は、この部品を描いたときの全体設定の時間帯。ページを移っても外枠（app/layout.tsx）は描き直されないので、
 * 開いている間に時間帯が変わっていたら、ページは新しい時間帯で出し、外枠を読み直す
 */
export function AddedMessages({
  messages,
  timeZone,
  children,
}: {
  messages: Partial<Messages>;
  timeZone: string;
  children: ReactNode;
}) {
  const outer = useMessages();
  const all = useMemo(() => ({ ...outer, ...messages }), [outer, messages]);
  const { refresh } = useRouter();
  const changed = useTimeZone() !== timeZone;
  useEffect(() => {
    if (!changed || refreshedFor === timeZone) return;
    refreshedFor = timeZone;
    refresh();
  }, [changed, timeZone, refresh]);
  return (
    <NextIntlClientProvider locale={useLocale()} messages={all} timeZone={timeZone}>
      {children}
    </NextIntlClientProvider>
  );
}
