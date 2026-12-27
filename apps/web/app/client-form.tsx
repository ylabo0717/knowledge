'use client';

import { type ComponentProps, useEffect, useRef, useSyncExternalStore } from 'react';

const subscribe = () => () => {};

/** JavaScript で送るフォーム。処理が動く前に送ると入力が URL に入り、元のクエリも消える。 */
export function ClientForm({
  children,
  ...props
}: Omit<ComponentProps<'form'>, 'method' | 'action'>) {
  // 最初からブラウザーで開くダイアログなどは、表示した時点で入力できるようにする。
  const ready = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  const fields = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    // 最初の HTML では無効で autoFocus が効かない。ほかに焦点を移していなければここで合わせる。
    if (ready && document.activeElement === document.body) {
      fields.current?.querySelector<HTMLElement>('[autofocus]')?.focus();
    }
  }, [ready]);

  return (
    <form {...props} method="post">
      {/* 共通ボタンは保存中の焦点を残すため aria-disabled だけにする。起動前は Enter も止めるため欄をまとめて無効にする。 */}
      <fieldset ref={fields} className="contents" disabled={!ready}>
        {children}
      </fieldset>
    </form>
  );
}
