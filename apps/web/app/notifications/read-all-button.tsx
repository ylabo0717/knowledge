'use client';

import { useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';
import { Button } from '../../components/ui/button';
import { CheckIcon } from '../../components/ui/icons';
import type { ShownNotifications } from '../../lib/api';
import { unseenNotifications } from '../../lib/unseen-notifications';
import { useFocusWhenGone } from '../../lib/use-focus-when-gone';
import { Failure } from '../failure-message';
import { useReadAll } from '../use-read-all';

interface Props {
  shown: ShownNotifications;
  headingId: string;
}

/** ほかのページだけに未読が残っているときも、ベルと同じく一括で既読にできる */
export function ReadAllButton({ unreadOnPage, ...props }: Props & { unreadOnPage: boolean }) {
  const count = useSyncExternalStore(
    unseenNotifications.subscribe,
    unseenNotifications.get,
    () => 'loading' as const,
  );
  return unreadOnPage || (typeof count === 'object' && count.unread > 0) ? (
    <ReadAll {...props} />
  ) : null;
}

/**
 * 並べたところまでをすべて既読にして、一覧を取り直す。
 * できなければ、わけをボタンの下に出す。未読がなくなると消えるので、フォーカスをページの見出し（headingId）へ移す
 */
function ReadAll({ shown, headingId }: Props) {
  const t = useTranslations('Notifications');
  const gone = useFocusWhenGone(headingId);
  const { error, readAll } = useReadAll(gone);
  return (
    <div className="grid justify-items-end gap-1">
      <Button size="small" onClick={() => readAll(shown)}>
        <CheckIcon />
        {t('readAll')}
      </Button>
      {error && <Failure className="m-0">{error}</Failure>}
    </div>
  );
}
