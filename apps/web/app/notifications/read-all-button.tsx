'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '../../components/ui/button';
import { CheckIcon } from '../../components/ui/icons';
import type { ShownNotifications } from '../../lib/api';
import { useFocusWhenGone } from '../../lib/use-focus-when-gone';
import { Failure } from '../failure-message';
import { useReadAll } from '../use-read-all';

/**
 * 並べたところまでをすべて既読にして、一覧を取り直す。
 * できなければ、わけをボタンの下に出す。未読がなくなると消えるので、フォーカスをページの見出し（headingId）へ移す
 */
export function ReadAllButton({
  shown,
  headingId,
}: {
  shown: ShownNotifications;
  headingId: string;
}) {
  const t = useTranslations('Notifications');
  const router = useRouter();
  const gone = useFocusWhenGone(headingId);
  const { error, readAll } = useReadAll(() => {
    gone();
    router.refresh();
  });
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
