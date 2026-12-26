import { type ReactNode, Suspense } from 'react';
import { findForPage, forPage, serverApi } from '../../../../lib/api-server';
import { editorModeOf } from '../../../../lib/editor-mode';
import { RereadIfTrashed } from '../../../trashed-note';
import { EditorMessages } from '../../editor-messages';
import { NoteEditor } from '../../note-editor';
import { DraftLinks, draftLinksForPage } from '../draft-links';

/**
 * 既存のノートの書く画面の中身（書く画面と、自分のノートの一覧の右）。path はログインが切れたときの戻り先。
 * 下書きは持ち主と共同編集者だけが読める。読めなければ、読んでいる人のユーザー ID を渡して unreadable に出すものを決めさせる（渡さなければ null）
 */
export async function editView(
  path: string,
  id: string,
  {
    besideList = false,
    unreadable = () => null,
  }: { besideList?: boolean; unreadable?: (userId: string) => ReactNode } = {},
): Promise<ReactNode> {
  const api = await serverApi();
  const draftLinks = draftLinksForPage(path, api, id);
  const [draft, me] = await Promise.all([
    findForPage(path, api.notes.getDraft({ id })),
    forPage(path, api.me.get()),
  ]);
  if (draft === null) return unreadable(me.id);
  return (
    <>
      <RereadIfTrashed id={id} />
      <EditorMessages>
        <NoteEditor
          note={draft}
          editorMode={editorModeOf(me)}
          fileMaxMib={me.fileMaxMib}
          userId={me.id}
          besideList={besideList}
        />
      </EditorMessages>
      {/* 公開しないメモは書く画面で開くので、つながりはここでも見せる。本文の下に足すだけなので、待つ間は場所を取らない */}
      <Suspense>
        <DraftLinks drafts={draftLinks} />
      </Suspense>
    </>
  );
}
