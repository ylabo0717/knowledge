'use client';

import { isolateHistory } from '@codemirror/commands';
import { safe } from '@orpc/client';
import { useTranslations } from 'next-intl';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from '../../components/ui/dialog';
import { CommentIcon } from '../../components/ui/icons';
import { browserApi, type NoteComment } from '../../lib/api';
import { allComments } from '../../lib/comment-pages';
import type { EditorBody } from '../../lib/editor-body';
import { commentAiLabel } from '../../lib/note-display';
import { attachmentsIn } from '../../lib/publish-confirm';
import { useNoteWords } from '../../lib/use-note-words';
import { actions, hint } from '../styles';

type List =
  | 'closed'
  | 'loading'
  | 'failed'
  | { comments: NoteComment[]; changed: boolean; checking: boolean };

export function AppendComment({
  noteId,
  writer,
  body,
}: {
  noteId: string;
  writer: string;
  body: Pick<EditorBody, 'view'>;
}) {
  const t = useTranslations('Comments');
  const common = useTranslations('Common');
  const { authorName } = useNoteWords();
  const [list, setList] = useState<List>('closed');
  const request = useRef<AbortController | null>(null);
  const added = useRef(false);

  const close = useCallback(() => {
    request.current?.abort();
    setList('closed');
  }, []);
  useLayoutEffect(() => close, [close]);

  async function read(selected?: NoteComment) {
    request.current?.abort();
    request.current = new AbortController();
    const { signal } = request.current;
    const result = await safe(
      allComments((cursor) =>
        browserApi.comments.list({ id: noteId, cursor }, { context: { writer }, signal }),
      ),
    );
    if (signal.aborted) return;
    if (result.error !== null) {
      setList('failed');
      return;
    }
    const comments = result.data.flatMap((thread) =>
      thread.deleted ? thread.replies : [thread, ...thread.replies],
    );
    if (!selected || !comments.some((c) => c.id === selected.id && c.body === selected.body)) {
      setList({ comments, changed: selected !== undefined, checking: false });
      return;
    }
    const view = body.view;
    if (!view || view.state.readOnly) return close();
    const from = view.state.doc.length;
    const insert = view.state.toText(from ? `\n\n${selected.body}` : selected.body);
    view.dispatch({
      changes: { from, insert },
      selection: { anchor: from + insert.length },
      annotations: isolateHistory.of('full'),
      scrollIntoView: true,
      userEvent: 'input.paste',
    });
    added.current = true;
    close();
  }

  return (
    <Dialog
      open={list !== 'closed'}
      onOpenChange={(next) => {
        if (!next) return close();
        added.current = false;
        setList('loading');
        void read();
      }}
    >
      <DialogTrigger size="small">
        <CommentIcon className="max-sm:ml-1" />
        <span className="max-sm:sr-only">{t('append')}</span>
      </DialogTrigger>
      <DialogContent finalFocus={() => (added.current ? body.view?.contentDOM : undefined)}>
        <DialogTitle>{t('append')}</DialogTitle>
        <div className="overflow-y-auto overscroll-contain">
          {list === 'closed' || list === 'loading' ? (
            <p role="status">{common('loading')}</p>
          ) : list === 'failed' ? (
            <p role="alert" className="text-danger">
              {t('failed')}
            </p>
          ) : (
            <>
              {list.changed && <p role="alert">{t('appendChanged')}</p>}
              {list.comments.length === 0 ? (
                <p role="status">{t('none')}</p>
              ) : (
                <p className={hint}>{t('appendGuide')}</p>
              )}
              {list.comments.map((comment) => (
                <div key={comment.id} className="border-t border-border py-3 wrap-anywhere">
                  <p className={hint}>
                    {t('commentBy', { name: authorName(comment.author) })}{' '}
                    {commentAiLabel(comment, t)}
                  </p>
                  <p className="whitespace-pre-wrap">{comment.body}</p>
                  {/* 他の人が添付したファイルは、持ち主が本文にリンクを写しても、元のコメントが消えると読者が開けなくなることがある */}
                  {attachmentsIn(comment.body).length > 0 ? (
                    <p className={hint}>{t('appendAttachment')}</p>
                  ) : (
                    <Button
                      size="small"
                      disabled={list.checking}
                      onClick={() => {
                        setList({ ...list, checking: true });
                        void read(comment);
                      }}
                    >
                      {t('appendBody')}
                    </Button>
                  )}
                </div>
              ))}
            </>
          )}
        </div>
        <div className={actions}>
          {typeof list === 'object' && list.checking && (
            <span role="status">{common('loading')}</span>
          )}
          <DialogClose>{t('closeAppend')}</DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
