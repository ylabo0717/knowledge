'use client';

import { safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { LabeledSwitch } from '../../components/ui/switch';
import { browserApi, type NoteDraft } from '../../lib/api';
import { useApiErrorMessage } from '../../lib/api-error-message';
import { Failure } from '../failure-message';

type NoteSetting = Pick<NoteDraft, 'id' | 'acceptsComments'>;

/** この画面で切り替えたこと。acceptsComments は画面に出す値で、送っている間は選んだ値、送り終えたら応答の値、送れなければ切り替える前の値 */
interface Change extends NoteSetting {
  sending: boolean;
  /** 送れなかったわけ */
  failure: string | null;
}

/** 「コメントと修正提案を受け付ける」のいまの値と、その切り替え */
export interface CommentsSetting {
  acceptsComments: boolean;
  sending: boolean;
  failure: string | null;
  change: (acceptsComments: boolean) => Promise<void>;
}

/**
 * note がコメントを受け付けるかの切り替え。切り替えるとすぐ API に送り、終わったら onChanged を呼ぶ。まだ作っていないノート（null）は送れない。
 * 切り替えた値はノートの ID と一緒に覚えて、note の値より優先する（切り替える前に送った自動保存の応答が、後から前の値を持って届くため）。
 * note がほかのノートに替わったら、そのノートの値を出す
 */
export function useCommentsSetting(
  note: NoteSetting | null,
  onChanged?: () => void,
): CommentsSetting {
  const t = useTranslations('CommentsSetting');
  const errorMessage = useApiErrorMessage();
  const [last, setLast] = useState<Change | null>(null);
  const change = last !== null && last.id === note?.id ? last : null;
  const current = change?.acceptsComments ?? note?.acceptsComments ?? true;
  const sending = change?.sending ?? false;
  return {
    acceptsComments: current,
    sending,
    failure: change?.failure ?? null,
    change: async (acceptsComments) => {
      // 送っている間の切り替えは送らない（後から送った方が先に届くと、画面と食い違う）
      if (note === null || sending) return;
      const { id } = note;
      setLast({ id, acceptsComments, sending: true, failure: null });
      const { error, data } = await safe(
        browserApi.notes.changeAcceptsComments({ id, acceptsComments }),
      );
      const settled: Change = {
        id,
        acceptsComments: data?.acceptsComments ?? current,
        sending: false,
        failure: error === null ? null : errorMessage(error, t('failed')),
      };
      // 送っている間にほかのノートで切り替えていれば、その値を上書きしない
      setLast((now) => (now?.id === id ? settled : now));
      if (error === null) onChanged?.();
    },
  };
}

/** 「コメントと修正提案を受け付ける」のスイッチ。送っている間は、フォーカスを失わないよう押せるままにする（切り替えは送らない） */
export function CommentsSwitch({
  setting,
  disabled,
}: {
  setting: CommentsSetting;
  disabled?: boolean;
}) {
  const t = useTranslations('CommentsSetting');
  return (
    <div data-agent-confirm={t('agent')}>
      <LabeledSwitch
        checked={setting.acceptsComments}
        disabled={disabled}
        onCheckedChange={setting.change}
      >
        {t('label')}
      </LabeledSwitch>
      {setting.failure !== null && <Failure className="mt-1 mb-0">{setting.failure}</Failure>}
    </div>
  );
}

/** 読む画面のコメントの欄で、持ち主が切り替える「コメントと修正提案を受け付ける」。終わったら画面を読み直し、書く欄を合わせる */
export function CommentsControl({ id, acceptsComments }: NoteSetting) {
  const router = useRouter();
  const setting = useCommentsSetting({ id, acceptsComments }, () => router.refresh());
  return <CommentsSwitch setting={setting} />;
}
