'use client';

import { createContext, type ReactNode, useContext, useState } from 'react';
import { CopyButton } from '../../settings/tokens/copy-button';
import { copyValue, noticeBox } from '../../styles';

type Shown = { secret: string; message: ReactNode };

const ShowSecret = createContext<(id: string, shown: Shown | null) => void>(() => {});

/** 送り先（id）の署名を確かめる値を、人に見せる。前に見せた値と入れ替わり、null なら消える */
export const useShowSecret = () => useContext(ShowSecret);

/**
 * 署名を確かめる値のお知らせ。足すフォーム（form）と一覧（children）の間に出す。横に送る表の中に置くと、幅が足りずに値が隠れるため。
 * 値を受け取れるのは、送り先を足した応答と交換した応答だけなので、続けてほかの送り先を足すか交換しても消さない。
 * 値は人が受け取る側に設定するもので、AI エージェントの操作の結果には出さない
 */
export function SecretNotices({ form, children }: { form: ReactNode; children: ReactNode }) {
  const [shown, setShown] = useState<ReadonlyMap<string, Shown>>(new Map());

  const show = (id: string, next: Shown | null) =>
    setShown((before) => {
      const rest = [...before].filter(([other]) => other !== id);
      return new Map(next === null ? rest : [...rest, [id, next]]);
    });

  return (
    <ShowSecret value={show}>
      {form}
      {[...shown].map(([id, { secret, message }]) => (
        <div key={id} role="status" className={`my-4 ${noticeBox}`} data-agent-hidden="">
          <p className="mt-0 mb-2 wrap-anywhere">{message}</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className={copyValue}>{secret}</code>
            <CopyButton key={secret} value={secret} />
          </div>
        </div>
      ))}
      {children}
    </ShowSecret>
  );
}
