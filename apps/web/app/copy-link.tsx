'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '../components/ui/button';
import { LinkIcon } from '../components/ui/icons';
import { Input } from '../components/ui/input';

/**
 * リンクの欄と「リンクをコピー」。label は欄の名前。結果は欄の下の status で読み上げる。
 * 写せなければ（クリップボードを使えない環境）、欄のリンクを選んでコピーしてもらう
 */
export function CopyLink({ label, url }: { label: string; url: string }) {
  const t = useTranslations('CopyLink');
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setResult('copied');
    } catch {
      setResult('failed');
    }
  }
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-1">
      <div className="flex flex-wrap gap-2">
        <Input
          readOnly
          aria-label={label}
          value={url}
          className="min-w-0 flex-1"
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button onClick={copy}>
          <LinkIcon />
          {t('copy')}
        </Button>
      </div>
      <p role="status" className="m-0">
        {result === 'copied' && t('copied')}
        {result === 'failed' && t('failed')}
      </p>
    </div>
  );
}
