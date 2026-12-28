import type { Metadata } from 'next';
import { dataTitle, editTitle } from '../../../../lib/page-title';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';
import { EditorMessages } from '../../editor-messages';
import { editView } from './edit-view';
import { LeftDraft } from './left-draft';

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  return dataTitle(editTitle((await params).id));
}

/** 書く画面（既存のノート）。下書きを読めなければ（持ち主か共同編集者でなければ）読む画面へ移す。ただし、このタブに保存できていない原稿が残っていれば、それを出す（left-draft.tsx） */
export default function EditNotePage({ params }: { params: Params }) {
  return (
    <main>
      <SkeletonWhenSlow kind="page" content={EditView({ params })} />
    </main>
  );
}

async function EditView({ params }: { params: Params }) {
  const { id } = await params;
  const { userId, editor } = await editView(`/notes/${encodeURIComponent(id)}/edit`, id);
  return (
    editor ?? (
      <EditorMessages>
        <LeftDraft id={id} userId={userId} />
      </EditorMessages>
    )
  );
}
