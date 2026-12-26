'use client';

import { useTranslations } from 'next-intl';
import { textLink } from './styles';

/**
 * 操作ができなかったときに、赤い知らせの中に出す文。ログインが切れたため（ApiErrors.UNAUTHORIZED）なら、ログインの画面へのリンクを添える。
 * 重要な操作の前の本人確認（ApiErrors.RECENT_LOGIN_REQUIRED）なら、ログイン中でも開けるようにして添える。
 * 書きかけの入力を失わず、戻ってもう一度押せるよう、別のタブで開く
 */
export function FailureMessage({ children }: { children: string }) {
  const t = useTranslations('ApiErrors');
  const common = useTranslations('Common');
  const confirm = children.includes(t('RECENT_LOGIN_REQUIRED'));
  if (!confirm && !children.includes(t('UNAUTHORIZED'))) return children;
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

/**
 * 押したボタンが画面の端にあると、そばに出した文は画面の外に入り、何も起きなかったように見える。出したときに見える所まで送る。
 * 見えていれば動かさない
 */
const bringIntoView = (message: HTMLElement | null) =>
  message?.scrollIntoView({ block: 'nearest' });

/**
 * 操作ができなかったとき、欄やボタンのそばに出す赤い段落。余白は置く所ごとに className で決める。
 * ページを開いたときから出す文には使わない（読んでいる所から勝手に送ってしまう）
 */
export function Failure({ children, className = '' }: { children: string; className?: string }) {
  return (
    <p ref={bringIntoView} role="alert" className={`${className} text-danger`}>
      <FailureMessage>{children}</FailureMessage>
    </p>
  );
}

/** 一覧の行の操作ができなかったとき、ボタンのそばに出す文。表のセルは折り返さない（dataCell）ので、幅を決めて折り返す */
export function RowFailure({ children }: { children: string }) {
  return <Failure className="max-w-72 whitespace-normal">{children}</Failure>;
}
