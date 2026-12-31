'use client';

import Link from 'next/link';
import { redirect, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '../../../../components/ui/alert-dialog';
import { TrashIcon, XIcon } from '../../../../components/ui/icons';
import { type EditorSession, unsettledSession } from '../../../../lib/editor-session';
import { useNoteWords } from '../../../../lib/use-note-words';
import { PageHeader } from '../../../page-header';
import { actions, textLink } from '../../../styles';
import { CopyDraft } from '../../copy-draft';
import { useWriterNotice } from '../../writer-only';

/**
 * 下書きを読めないノート（ゴミ箱に移したか、完全に削除した。自分のノートでない）の書く画面。
 * このタブに、読んでいる人（userId）が保存できていない原稿が残っていれば、写すか捨てられるようにする。残っていなければ読む画面へ移し、読む画面で読めるかを決める
 */
export function LeftDraft(props: { id: string; userId: string }) {
  // ほかのタブで別の人がログインして描き直したら作り直し、前の人の原稿を見せない
  return <LeftDraftOf key={props.userId} {...props} />;
}

function LeftDraftOf({ id, userId }: { id: string; userId: string }) {
  // 破棄しても、自分のノートへ移るまでこの画面のままにする
  const [session] = useState(() => unsettledSession(id, userId));
  if (session === null) redirect(`/notes/${encodeURIComponent(id)}`);
  return <Remains session={session} />;
}

function Remains({ session }: { session: EditorSession }) {
  const t = useTranslations('LeftDraft');
  const { displayTitle } = useNoteWords();
  const router = useRouter();
  const [draft] = useState(session.state.draft);
  const title = displayTitle(draft.title);
  // 出ている間は、右下の知らせ（app/left-editors.tsx）を出さない。離れるときに、元に戻されていれば保存できる
  useEffect(() => session.show(), [session]);
  // 案内どおりゴミ箱から元に戻し、「戻る」で来たとき（隠れて残った画面がまた出たとき）は、読み直して続きを書く画面にする
  const shown = useRef(false);
  useEffect(() => {
    if (shown.current) router.refresh();
    shown.current = true;
  }, [router]);

  const notice = useWriterNotice(session.writer);
  if (notice) return notice;

  function discard() {
    session.discard();
    router.replace('/me/notes');
  }

  return (
    <>
      <PageHeader title={t('title', { title })} guide={t('gone')} />
      <p>
        {t.rich('guide', {
          a: (text) => (
            <Link href="/trash" className={textLink}>
              {text}
            </Link>
          ),
        })}
      </p>
      <div className={`${actions} mt-6`}>
        <CopyDraft draft={draft} />
        <AlertDialog>
          <AlertDialogTrigger>
            <TrashIcon />
            {t('discard')}
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogTitle>{t('confirmTitle', { title })}</AlertDialogTitle>
            <AlertDialogDescription>{t('confirmGuide')}</AlertDialogDescription>
            <div className={actions}>
              <AlertDialogClose>
                <XIcon />
                {t('cancel')}
              </AlertDialogClose>
              <AlertDialogClose value="confirm" tone="danger" action={discard}>
                <TrashIcon />
                {t('confirm')}
              </AlertDialogClose>
            </div>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </>
  );
}
