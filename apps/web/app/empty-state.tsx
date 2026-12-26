import Link from 'next/link';
import type { ReactNode } from 'react';
import { linkButton } from './styles';

/**
 * 並べるものがまだないときの表示（空の状態）。何がないかと、どうすれば出てくるかを伝え、
 * 次の一歩があれば action のリンクをボタンの見た目で出す
 */
export function EmptyState({
  children,
  action,
}: {
  children: ReactNode;
  action?: { href: string; icon: ReactNode; label: string };
}) {
  return (
    <div className="rounded-card border-[1.5px] border-border-strong border-dashed bg-bg px-6 py-10 text-center text-muted">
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
