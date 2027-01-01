'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';

/** ダイアログの中の提案の一覧。題と「閉じる」を残して、一覧だけを縦に送る */
export const suggestionList =
  'm-0 grid min-h-0 list-none grid-cols-[minmax(0,1fr)] content-start gap-6 overflow-y-auto overscroll-contain p-0';

/** 文をどう直すか。before と after は、直す文の前後の文字 */
export function TextChange({
  before,
  original,
  replacement,
  after,
}: {
  before?: string;
  original: string;
  replacement: string;
  after?: string;
}) {
  const t = useTranslations('TextChange');
  return (
    <p className="wrap-anywhere m-0 rounded-control bg-subtle-bg px-3 py-2">
      {before}
      <span className="sr-only">{t('before')}</span>
      <del className="bg-danger-bg text-danger">{original}</del>
      <span className="sr-only">{t('after')}</span>
      <ins className="bg-added-bg text-added no-underline">{replacement}</ins>
      {after}
    </p>
  );
}

/** 決めた結果。押したボタンと入れ替わるので、フォーカスを受け継いで読み上げる。ほかの提案へ移っていたら、そのまま続けてもらう */
export function Decided({ children }: { children: string }) {
  const message = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body) message.current?.focus();
  }, []);
  return (
    <p ref={message} tabIndex={-1} className="m-0 font-semibold">
      {children}
    </p>
  );
}
