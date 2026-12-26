'use client';

import type { ComponentType } from 'react';
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '../../components/ui/alert-dialog';
import { XIcon } from '../../components/ui/icons';
import type { AdminUser } from '../../lib/api';
import { RowFailure } from '../failure-message';
import { actions } from '../styles';
import { useUserChange } from './use-user-change';

/** ユーザーの一覧の行の変更。ダイアログで確かめてから変える */
export function ConfirmChange({
  icon: Icon,
  danger,
  text,
  change,
  user,
  headingId,
}: {
  icon: ComponentType;
  danger: boolean;
  text: Record<
    'change' | 'label' | 'title' | 'description' | 'confirm' | 'cancel' | 'failed',
    string
  >;
  change: () => Promise<unknown>;
  user: AdminUser;
  headingId: string;
}) {
  const { error, run } = useUserChange(user, headingId);

  return (
    <>
      <AlertDialog>
        <AlertDialogTrigger tone={danger ? 'danger' : 'default'} aria-label={text.label}>
          <Icon />
          {text.change}
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogTitle>{text.title}</AlertDialogTitle>
          <AlertDialogDescription>{text.description}</AlertDialogDescription>
          <div className={actions}>
            <AlertDialogClose>
              <XIcon />
              {text.cancel}
            </AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              tone={danger ? 'danger' : 'primary'}
              action={() => run(change, text.failed)}
              data-agent-confirm={text.confirm}
            >
              <Icon />
              {text.change}
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
      {error && <RowFailure>{error}</RowFailure>}
    </>
  );
}
