import Link from 'next/link';
import type { ReactNode } from 'react';
import { linkButton } from './styles';

/**
 * 並べるものがまだないときの表示（空の状態）。何がないかと、どうすれば出てくるかを伝え、
 * 次の一歩があれば action のリンクをボタンの見た目で出す。
 * 画面の中身がそれだけになる所では、icon に何が並ぶ場所かを表すアイコンを渡す（パネルや節の中の小さな空には付けない）
 */
export function EmptyState({
  icon,
  children,
  action,
}: {
  icon?: ReactNode;
  children: ReactNode;
  action?: { href: string; icon: ReactNode; label: string };
}) {
  return (
    <div className="rounded-card border-[1.5px] border-border-strong border-dashed bg-bg px-6 py-10 text-center text-muted">
      {icon && (
        <span className="mb-3 inline-flex size-12 items-center justify-center rounded-full bg-accent-soft text-accent text-title">
          {icon}
        </span>
      )}
      <p className="m-0">{children}</p>
      {action && (
        <Link href={action.href} className={`${linkButton('primary')} mt-4`}>
          {action.icon}
          {action.label}
        </Link>
      )}
    </div>
  );
}
