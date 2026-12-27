'use client';

import { type ReactNode, Suspense, useState } from 'react';
import { FreshOnOpen } from './fresh-on-open';
import { SectionArrival } from './section-arrival';

interface BoundaryProps {
  ready: boolean;
  fallback: ReactNode;
  children: ReactNode;
}

/**
 * ページの中身を置く所。開き直すたびに中身を作り直し、いま届いた値で始める（FreshOnOpen）。
 * 書きかけの入力（コメントと管理用の文面）が中にあるページは、keepsInput で作り直さない。そのページで届いた値を状態に持つ部品は、lib/server-value.ts を使う
 */
export function SteadyBoundary({
  keepsInput = false,
  ...props
}: BoundaryProps & { keepsInput?: boolean }) {
  const boundary = <Boundary {...props} />;
  return keepsInput ? boundary : <FreshOnOpen>{boundary}</FreshOnOpen>;
}

/**
 * 中身を Suspense で包むかを最初に出したときに決め、読み直しても（router.refresh）変えない。
 * 途中で変えると、中の部品が作り直されて書きかけの入力が消える。包んでいないときに読み直しが遅れれば、いまの画面のまま待つ
 * 中身が出たら、URL の節へ移る（SectionArrival）
 */
function Boundary({ ready, fallback, children }: BoundaryProps) {
  const [direct] = useState(ready);
  const content = (
    <>
      {children}
      <SectionArrival />
    </>
  );
  return direct ? content : <Suspense fallback={fallback}>{content}</Suspense>;
}
