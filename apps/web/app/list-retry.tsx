'use client';

import { useRouter } from 'next/navigation';
import { type ReactNode, useTransition } from 'react';
import { SectionRetry } from './notes/[id]/section';

/**
 * 一覧を読み込めなかったときの案内と「もう一度読み込む」。押すとページを画面のサーバーで描き直し、
 * 描き直し終わるまで押せない。一覧の外（ヘッダーの検索・人気のタグ・一覧の切り替え）はそのまま使える
 */
export function ListRetry({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <SectionRetry pending={pending} onRetry={() => startTransition(() => router.refresh())}>
      {children}
    </SectionRetry>
  );
}
