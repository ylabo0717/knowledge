'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '../../../components/ui/button';
import { CopyIcon } from '../../../components/ui/icons';

/** 値を写すボタン。label は、同じ画面にいくつも並ぶときに何を写すかを読み上げる名前 */
export function CopyButton({ value, label }: { value: string; label?: string }) {
  const t = useTranslations('CopyButton');
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setState('copied');
    } catch {
      setState('failed');
    }
  }

  return (
    <>
      <Button aria-label={label} onClick={copy}>
        <CopyIcon />
        {t('copy')}
      </Button>
      <span aria-live="polite">
        {state === 'copied' && t('copied')}
        {state === 'failed' && t('failed')}
      </span>
    </>
  );
}
