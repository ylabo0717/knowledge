'use client';

import { useTranslations } from 'next-intl';
import { type Ref, useEffect, useRef } from 'react';
import { textLink } from './styles';

/**
 * 操作ができなかったときに、赤い知らせの中に出す文。ログインが切れたため（ApiErrors.UNAUTHORIZED）なら、ログインの画面へのリンクを添える。
 * 重要な操作の前の本人確認（ApiErrors.RECENT_LOGIN_REQUIRED）なら、ログイン中でも開けるようにして添える。
 * 書きかけの入力を失わず、戻ってもう一度押せるよう、別のタブで開く
 */
export function FailureMessage({
  children,
  loginRequired,
}: {
  children: string;
  loginRequired?: boolean;
}) {
  const t = useTranslations('ApiErrors');
  const common = useTranslations('Common');
  const confirm = children.includes(t('RECENT_LOGIN_REQUIRED'));
  if (!loginRequired && !confirm && !children.includes(t('UNAUTHORIZED'))) return children;
  return (
    <>
      {children}{' '}
      <a
        href={confirm ? '/login?confirm=1' : '/login'}
        target="_blank"
        className={`${textLink} whitespace-nowrap`}
        rel="noopener"
      >
        {common('openLogin')}
      </a>
    </>
  );
}

/** 操作ができなかったとき、欄やボタンのそばに出す赤い段落。余白は置く所ごとに className で決める */
export function Failure({
  children,
  className = '',
  loginRequired,
  ref,
}: {
  children: string;
  className?: string;
  loginRequired?: boolean;
  ref?: Ref<HTMLParagraphElement>;
}) {
  return (
    <p ref={ref} role="alert" className={`${className} text-danger`}>
      <FailureMessage loginRequired={loginRequired}>{children}</FailureMessage>
    </p>
  );
}

/**
 * 一覧の行の操作ができなかったとき、ボタンのそばに出す文。表のセルは折り返さない（dataCell）ので、幅を決めて折り返す。
 * 長い一覧では、押したボタンが画面の端にあると、文は画面の外に入り、何も起きなかったように見える。出したときに見える所まで送る。
 * 送り位置が整数に丸められても文の端が切れないよう、上下にスクロール用の余白を取る。
 * ほかのページから戻ると effect はもう一度動く（Activity）が、読んでいる所から動かさないよう、送るのは 1 回だけ
 */
export function RowFailure({ children }: { children: string }) {
  const message = useRef<HTMLParagraphElement>(null);
  const brought = useRef(false);
  useEffect(() => {
    if (brought.current) return;
    brought.current = true;
    message.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  return (
    <Failure ref={message} className="max-w-72 scroll-my-2 whitespace-normal">
      {children}
    </Failure>
  );
}
