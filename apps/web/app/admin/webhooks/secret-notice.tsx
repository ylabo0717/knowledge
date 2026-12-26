import type { ReactNode } from 'react';
import { CopyButton } from '../../settings/tokens/copy-button';
import { copyValue, notice } from '../../styles';

/**
 * 署名を確かめる値のお知らせ。値を受け取れるのは、送り先を足した応答と交換した応答だけなので、そのすぐあとにだけ見せる。
 * 人が受け取る側に設定するもので、AI エージェントの操作の結果には出さない
 */
export function SecretNotice({ secret, children }: { secret: string; children: ReactNode }) {
  return (
    <div role="status" className={notice} data-agent-hidden="">
      <p className="mt-0 mb-2 wrap-anywhere">{children}</p>
      <div className="flex flex-wrap items-center gap-2">
        <code className={copyValue}>{secret}</code>
        <CopyButton key={secret} value={secret} />
      </div>
    </div>
  );
}
