import { useTranslations } from 'next-intl';
import { ClientMessages } from '../../../i18n/client-messages';
import { findForPage, forPage, serverApi } from '../../../lib/api-server';
import { newBookPath } from '../../../lib/books';
import { headingTitle } from '../../../lib/page-title';
import { PageHeader } from '../../page-header';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import { BookForm } from '../book-form';

export const generateMetadata = headingTitle('BookForm');

type SearchParams = Promise<{ note?: string | string[] }>;

/** 本を作る画面。保存するまで何も作らない。読む画面から来たとき（?note=）は、そのノートを初めから並べておく */
export default function NewBookPage({ searchParams }: { searchParams: SearchParams }) {
  const t = useTranslations('BookForm');
  return (
    <main>
      <PageHeader title={t('title')} />
      <SkeletonWhenSlow kind="page" content={NewBook({ searchParams })} />
    </main>
  );
}

async function NewBook({ searchParams }: { searchParams: SearchParams }) {
  const { note: raw } = await searchParams;
  const noteId = typeof raw === 'string' ? raw : null;
  const path = noteId === null ? '/books/new' : newBookPath(noteId);
  const api = await serverApi();
  // 並べ終えてからログインを求めると入力が無駄になるので、先に確かめる
  const [me, note] = await Promise.all([
    forPage(path, api.me.get()),
    noteId === null ? null : findForPage(path, api.notes.get({ id: noteId, format: 'none' })),
  ]);
  const first = note
    ? [
        {
          id: note.id,
          number: note.number,
          title: note.title,
          updatedAt: note.updatedAt,
          revision: note.revision,
          author: note.author,
          visibility: note.visibility,
          status: note.status,
        },
      ]
    : [];
  return (
    <ClientMessages names={['BookForm', 'EmojiPicker', 'NoteFinder', 'CopyButton']}>
      <BookForm book={null} first={first} userId={me.id} />
    </ClientMessages>
  );
}
