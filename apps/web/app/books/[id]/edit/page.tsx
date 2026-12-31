import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ClientMessages } from '../../../../i18n/client-messages';
import { forPage, serverApi } from '../../../../lib/api-server';
import { bookPath } from '../../../../lib/books';
import { dataTitle, editBookTitle } from '../../../../lib/page-title';
import { PageHeader } from '../../../page-header';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';
import { BookForm } from '../../book-form';

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  return dataTitle(editBookTitle((await params).id));
}

/** 本を編集する画面。作った人だけが開け、ほかの人は本のページへ移す */
export default function EditBookPage({ params }: { params: Params }) {
  const t = useTranslations('BookForm');
  return (
    <main>
      <PageHeader title={t('editTitle')} />
      <SkeletonWhenSlow kind="page" content={EditBook({ params })} />
    </main>
  );
}

async function EditBook({ params }: { params: Params }) {
  const { id } = await params;
  const book = await forPage(`${bookPath(id)}/edit`, (await serverApi()).books.get({ id }));
  if (book.noteIds === null) redirect(bookPath(id));
  return (
    <ClientMessages names={['BookForm', 'EmojiPicker', 'NoteFinder', 'CopyButton']}>
      <BookForm book={book} userId={book.author.id} />
    </ClientMessages>
  );
}
