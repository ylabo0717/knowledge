'use client';

import { useTranslations } from 'next-intl';
import { useLayoutEffect, useRef } from 'react';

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

/**
 * 指摘が指している文と、書き直した文。どこをどう直すかは書き手が決めるので、段落の前後は出さない。何行にも渡るので、改行を残して上下に並べる。
 * 書き直した文が空なら、指している文を消すこと
 */
export function RemarkText({
  original,
  replacement,
}: {
  original: string | null;
  replacement: string | null;
}) {
  const t = useTranslations('TextChange');
  if (original === null && !replacement) return null;
  return (
    <p className="wrap-anywhere m-0 grid gap-1 whitespace-pre-wrap rounded-control bg-subtle-bg px-3 py-2">
      {original !== null &&
        (replacement === null ? (
          <span>{original}</span>
        ) : (
          <del className="bg-danger-bg text-danger">
            <span className="sr-only">{t('before')}</span>
            {original}
          </del>
        ))}
      {replacement && (
        <ins className="bg-added-bg text-added no-underline">
          <span className="sr-only">{t('after')}</span>
          {replacement}
        </ins>
      )}
    </p>
  );
}

/** 決めた結果と、見送ったときの返事（reply）。押したボタンと入れ替わるので、フォーカスを受け継いで読み上げる。ほかの提案へ移っていたら、そのまま続けてもらう */
export function Decided({ children, reply }: { children: string; reply: string | null }) {
  const t = useTranslations('Decided');
  const message = useRef<HTMLParagraphElement>(null);
  // 描いたあとまで待つと、ダイアログが先に、なくなったボタンの代わりに自分へフォーカスを移す
  useLayoutEffect(() => {
    if (document.activeElement === document.body) message.current?.focus();
  }, []);
  return (
    <>
      <p ref={message} tabIndex={-1} className="m-0 font-semibold outline-hidden">
        {children}
      </p>
      {reply !== null && (
        <p className="wrap-anywhere m-0 whitespace-pre-wrap">{t('reply', { text: reply })}</p>
      )}
    </>
  );
}
