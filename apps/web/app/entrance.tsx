import type { ReactNode } from 'react';
import { PageHeader } from './page-header';
import { hint } from './styles';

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
    // 引くのは、隠したヘッダーの高さと、それと同じだけ下に空ける余白
    <main
      data-layout="entrance"
      className="mx-auto mt-0 mb-(--header-height) box-border flex min-h-[calc(100dvh-2*var(--header-height))] max-w-110 flex-col justify-center p-4"
    >
      <div className="surface">
        <PageHeader centered title={title} />
        {children}
      </div>
      {below && <div className={`${hint} mt-6 text-center`}>{below}</div>}
    </main>
  );
}
