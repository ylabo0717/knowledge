import { ATTACHMENT_TEXT_LIMIT_MAX } from '@knowledge/contract';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { DownloadIcon } from '../../../components/ui/icons';
import { ClientMessages } from '../../../i18n/client-messages';
import { forPage, sectionForPage, serverApi } from '../../../lib/api-server';
import { attachmentPath, attachmentSource, returnNote } from '../../../lib/attachment-path';
import { formatBytes, kindLabel, viewerPages } from '../../../lib/file-cards';
import { dataTitle } from '../../../lib/page-title';
import { PageHeader } from '../../page-header';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import { linkButton, noteMeta, notice, textLink } from '../../styles';
import { HtmlViewer } from './html-viewer';
import { PdfViewer } from './pdf-viewer';
import { TextViewer } from './text-viewer';

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ source?: string | string[] }>;
};

export async function generateMetadata({ params }: Pick<Props, 'params'>): Promise<Metadata> {
  const { id } = await params;
  return dataTitle((await serverApi()).attachments.get({ id }).then((file) => file.filename));
}

/**
 * 添付ファイルの画面。本文の PDF・Word・PowerPoint のカードと、HTML の「大きく表示」から移る。HTML は画面いっぱいに表示する。PDF はジョブ処理が読み終えていれば、Word と PowerPoint は PDF に変換し終えていればページを並べて見せ、
 * どのファイルでもダウンロードできる。読めるのは API が添付ファイルを読ませる人だけ（読めなければ 404）。ログインが要る
 */
export default function AttachmentPage({ params, searchParams }: Props) {
  return (
    <main>
      <ClientMessages names={['AttachmentViewer', 'BodyCards']}>
        <SkeletonWhenSlow kind="page" content={AttachmentView({ params, searchParams })} />
      </ClientMessages>
    </main>
  );
}

async function AttachmentView({ params, searchParams }: Props) {
  const t = await getTranslations('Attachment');
  const common = await getTranslations('Common');
  const tCards = await getTranslations('BodyCards');
  const { id } = await params;
  const source = attachmentSource((await searchParams).source);
  const path = attachmentPath(id, source);
  const api = await serverApi();
  const file = await forPage(path, api.attachments.get({ id }));
  if (file.contentType === 'text/html') return <HtmlViewer file={file} />;
  const back = await returnNote(file.id, source, async (noteId) => {
    const note = await api.notes.get({ id: noteId, format: 'markdown' });
    return note.markdown;
  });
  const content = file.contentType === 'application/pdf' ? file.content : null;
  const preview =
    file.contentType === 'text/plain' && file.content?.status === 'read'
      ? await sectionForPage(path, api.attachments.text({ id, limit: ATTACHMENT_TEXT_LIMIT_MAX }))
      : null;
  const pages = viewerPages(file);
  const meta = [
    kindLabel(file.contentType, tCards),
    pages === null ? null : tCards('pages', { pageCount: pages.pageCount }),
    formatBytes(file.size),
  ].filter((part) => part !== null);
  return (
    <article>
      <PageHeader title={file.filename} />
      <div className={`${noteMeta} mb-6`}>
        {back && (
          <Link href={`/notes/${back}`} className={textLink}>
            {t('source')}
          </Link>
        )}
        <span>{meta.join(' · ')}</span>
        <a href={file.url} download className={linkButton('default', 'small')}>
          <DownloadIcon />
          {t('download')}
        </a>
      </div>
      {file.contentType === 'text/plain' &&
        (preview?.content?.status === 'read' ? (
          <>
            <TextViewer key={path} id={id} source={source} text={preview.content.text} />
            {(preview.content.nextOffset !== null || preview.content.truncated) && (
              <p className={notice}>{t('partial')}</p>
            )}
          </>
        ) : file.content?.status === 'read' && preview === null ? (
          <p className={notice}>
            {t('textFailed')}{' '}
            <a className={textLink} href={path}>
              {common('reload')}
            </a>
          </p>
        ) : (
          <p className={notice}>
            {t(file.content?.status === 'pending' ? 'textPending' : 'previewUnavailable')}
          </p>
        ))}
      {pages !== null && <PdfViewer key={path} id={file.id} url={pages.pdfUrl} source={source} />}
      {content?.status === 'pending' && <p className={notice}>{t('pending')}</p>}
      {content?.status === 'unreadable' && <p className={notice}>{t('unreadable')}</p>}
      {file.preview?.status === 'pending' && <p className={notice}>{t('previewPending')}</p>}
      {file.preview?.status === 'unavailable' && (
        <p className={notice}>{t('previewUnavailable')}</p>
      )}
    </article>
  );
}
