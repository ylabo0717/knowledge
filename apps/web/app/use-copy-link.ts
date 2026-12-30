'use client';

import { useEffect, useState } from 'react';

/** ボタンに「コピーしました」を出しておく時間 */
const COPIED_MS = 2_000;

/** リンクをクリップボードに写す操作と、その結果。url は、写したか写せなかったリンク */
export function useCopyLink(path: string) {
  const [result, setResult] = useState<{ copied: boolean; url: string } | null>(null);
  useEffect(() => {
    if (!result?.copied) return;
    const timer = setTimeout(() => setResult(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [result]);
  const copy = async () => {
    const url = `${window.location.origin}${path}`;
    try {
      await navigator.clipboard.writeText(url);
      setResult({ copied: true, url });
    } catch {
      setResult({ copied: false, url });
    }
  };
  return { result, copy };
}
