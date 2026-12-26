import { useTranslations } from 'next-intl';
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '../../components/ui/alert-dialog';
import { PenIcon, TrashIcon } from '../../components/ui/icons';
import { useConfirmUnload } from '../../lib/use-confirm-unload';
import { actions } from '../styles';

/**
 * 図・画像・表の編集を閉じるときに、まだ本文に入れていない変更（changed）を破棄してよいかを確かめるダイアログ。
 * 変更があるままタブを閉じる・読み込み直すときは、ブラウザーに確かめさせる
 */
export function DiscardGuard({
  changed,
  open,
  onOpenChange,
  title,
  onDiscard,
}: {
  changed: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  onDiscard: () => void;
}) {
  const t = useTranslations('BodyEditor.discard');
  useConfirmUnload(changed);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{t('guide')}</AlertDialogDescription>
        <div className={actions}>
          <AlertDialogClose>
            <PenIcon />
            {t('keepEditing')}
          </AlertDialogClose>
          <AlertDialogClose value="confirm" tone="danger" action={onDiscard}>
            <TrashIcon />
            {t('discard')}
          </AlertDialogClose>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
