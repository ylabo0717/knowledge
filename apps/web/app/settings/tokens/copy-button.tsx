'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button, type ButtonSize } from '../../../components/ui/button';
import { CopyIcon } from '../../../components/ui/icons';
import { copyValue } from '../../styles';

/** 値を写すボタン。label は、同じ画面にいくつも並ぶときに何を写すかを読み上げる名前。children は「コピー」の代わりに出す名前 */
export function CopyButton({
  value,
  label,
  size,
  children,
}: {
  value: string;
  label?: string;
  size?: ButtonSize;
  children?: string;
}) {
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
      <Button size={size} aria-label={label} onClick={copy}>
        <CopyIcon />
        {children ?? t('copy')}
      </Button>
      {/* 空の間は並びから外す（右のボタンとの間が、2 つ分あく） */}
      <span aria-live="polite" className="empty:absolute">
        {state === 'copied' && t('copied')}
        {state === 'failed' && t('failed')}
      </span>
    </>
  );
}

/** 値と、それを写すボタン */
export function CopyRow({ value, label }: { value: string; label?: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {/* 何行もある値は幅いっぱいに広げ、ボタンを下に置く（横に並ぶと、ボタンが値の途中の高さに浮く） */}
      <code className={`${copyValue} ${value.includes('\n') ? 'box-border w-full' : ''}`}>
        {value}
      </code>
      {/* 値が変わったら「コピーしました」を消す */}
      <CopyButton key={value} value={value} label={label} />
    </div>
  );
}
