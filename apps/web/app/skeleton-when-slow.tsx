import type { ComponentProps, ReactNode } from 'react';
import { settlesWithin } from '../lib/settles-within';
import { LoadingSkeleton } from './loading-skeleton';
import { SteadyBoundary } from './steady-boundary';

/** 読み込み中の形を出すまでに中身を待つ時間（ミリ秒） */
const SKELETON_DELAY_MS = 150;

/**
 * 中身がすぐ届けばそのまま出し、待たせるときだけ読み込み中の形を見せる。
 * React は読み込み中の形（Suspense の fallback）を一度出すと、次の中身を出すまで 300ms 空ける。いつも先に形を出すと、
 * 数十 ms で届く中身まで 300ms 待たせてしまう。
 * content には、中身を作る async の部品を呼んだ結果を渡す。中身の中で別の async の部品を待つなら、そこにもこの部品を使う
 * （待たせるときに、形を出せないまま前の画面が残るため）
 */
export async function SkeletonWhenSlow({
  kind,
  content,
  keepsInput,
}: {
  kind: ComponentProps<typeof LoadingSkeleton>['kind'];
  content: Promise<Awaited<ReactNode>>;
  /** 開き直しても、書きかけの入力を残すために中身を作り直さない（SteadyBoundary） */
  keepsInput?: boolean;
}) {
  const ready = await settlesWithin(content, SKELETON_DELAY_MS);
  return (
    <SteadyBoundary
      ready={ready}
      fallback={<LoadingSkeleton kind={kind} />}
      keepsInput={keepsInput}
    >
      {ready ? await content : content}
    </SteadyBoundary>
  );
}
