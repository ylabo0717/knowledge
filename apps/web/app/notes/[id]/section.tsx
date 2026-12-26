'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { RefreshIcon } from '../../../components/ui/icons';
import { pageFailure } from '../../../lib/page-failure';
import { useReopened, useServerValue } from '../../../lib/server-value';

/**
 * 読む画面の本文の下の欄（コメント・このノートへのリンク）の中身と、その欄だけの読み込み直し。initial はページを描いたときに
 * 取れた中身で、取れなければ null。reload は load で取り直し、取れなければ前の中身を残して failed にする（投げない）。
 * ページを読み直したか開き直したときに取れなかった（null が届いた）ときも、一度取れていれば同じ（コメントの書きかけのある欄を消さない）。
 * そのあと新しい中身が届けば、failed は消す。reload は取り直せたかを返す。読み直しが重なり、あとから始めたほうが先に済んだら、
 * 前に始めたほうの結果は古いので使わず、あとから始めたほうの成否を返す。開き直して中身が届いたときも、その前に始めた読み直しの
 * 結果は使わない。同じ画面のまま中身が届いたときは、どちらが新しいか分からないので、読み直しの結果を使う
 * ログインが切れた・読めなくなったときは欄の失敗にせず、ページを読み直して画面のサーバーに読めるかを確かめ直させる
 * （ログインの画面か、見つからない画面になる）。読み込み直しは欄の要求だけを送り、閲覧の記録は送り直さない
 */
export function useSection<T>(initial: T | null, load: () => Promise<T>) {
  const router = useRouter();
  const [data, setData] = useServerValue(initial);
  const [last, setLast] = useState(data);
  const [failed, setFailed] = useState(false);
  if (data !== null && data !== last) {
    setLast(data);
    setFailed(false);
  }
  const [pending, setPending] = useState(false);
  useReopened(() => {
    setFailed(false);
    if (initial !== null) setPending(false);
  });
  const started = useRef(0);
  const settled = useRef({ order: 0, loaded: true });
  const { bfcacheId } = router;
  const opened = useRef(bfcacheId);
  useLayoutEffect(() => {
    if (opened.current === bfcacheId) return;
    opened.current = bfcacheId;
    if (initial !== null) settled.current = { order: ++started.current, loaded: true };
  }, [bfcacheId, initial]);
  const reload = async (): Promise<boolean> => {
    const order = ++started.current;
    /** この読み直しの成否を最後のものとして残す。あとから始めたものがもう済んでいれば false */
    const settle = (loaded: boolean) => {
      if (order < settled.current.order) return false;
      settled.current = { order, loaded };
      return true;
    };
    setPending(true);
    try {
      const loaded = await load();
      if (settle(true)) {
        setData(loaded);
        setFailed(false);
      }
    } catch (error) {
      if (settle(false)) {
        if (pageFailure(error) === 'other') setFailed(true);
        else router.refresh();
      }
    } finally {
      if (order === started.current) setPending(false);
    }
    return settled.current.loaded;
  };
  return {
    data: data ?? last,
    failed: failed || (data === null && last !== null),
    pending,
    reload,
  };
}

/**
 * 欄の中身を読み込めなかったときの案内と「再読み込み」。読み込み直している間は押せない。
 * 読み込めると消えるので、フォーカスがあれば、欄（section・ダイアログ）の題へ、題がないか欄ごと消えたなら、ページの見出しへ移す
 */
export function SectionRetry({
  children,
  pending,
  onRetry,
}: {
  children: ReactNode;
  pending: boolean;
  onRetry: () => void;
}) {
  const t = useTranslations('Common');
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const alert = root.current;
    return () => {
      if (alert === null || !alert.contains(document.activeElement)) return;
      const area = alert.closest('section[aria-labelledby], [role=dialog], main');
      const headings = [
        document.getElementById(area?.getAttribute('aria-labelledby') ?? ''),
        area?.querySelector<HTMLElement>('h1'),
        alert.closest('main')?.querySelector<HTMLElement>('h1'),
      ];
      // この時点ではまだ消えていないので、消え終わってから、残った見出しを選ぶ
      queueMicrotask(() => {
        const heading = headings.find((element) => element?.isConnected);
        if (!heading) return;
        heading.tabIndex = -1;
        heading.focus();
      });
    };
  }, []);
  return (
    <div ref={root} role="alert" className="my-3 flex flex-wrap items-center gap-x-3 gap-y-2">
      <p className="m-0 text-danger">{children}</p>
      <Button size="small" onClick={onRetry} disabled={pending}>
        <RefreshIcon />
        {t('reload')}
      </Button>
    </div>
  );
}
