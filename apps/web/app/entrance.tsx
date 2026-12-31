import type { ReactNode } from 'react';
import { PageHeader } from './page-header';

/**
 * 入口の画面（ログイン・初回）の形。小さな面を画面の真ん中に置き、印と見出しの下に、することを 1 つだけ出す。
 * 面の下（below）には、することの妨げにならない案内を置く。ヘッダーは globals.css が隠す
 */
export function Entrance({
  title,
  children,
  below,
}: {
  title: string;
  children: ReactNode;
  below?: ReactNode;
}) {
  return (
    <main data-layout="entrance">
      <div className="surface">
        <PageHeader centered title={title} />
        {children}
      </div>
      {below && <div className="mt-6 text-center text-meta text-muted">{below}</div>}
    </main>
  );
}
