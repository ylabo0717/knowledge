import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { ClientMessages } from '../../../i18n/client-messages';
import type { Words } from '../../../i18n/words';
import type { FailedDelivery, SemanticIndex } from '../../../lib/api';
import { sectionForAdminPage, serverApi } from '../../../lib/api-server';
import { getNoteWords } from '../../../lib/get-note-words';
import type { NoteWords } from '../../../lib/note-display';
import { headingTitle } from '../../../lib/page-title';
import { useNoteWords } from '../../../lib/use-note-words';
import { EmptyState } from '../../empty-state';
import { ListFailed } from '../../paged-list';
import { ScrollArea } from '../../scroll-area';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import {
  badge,
  columnHeader,
  dataCell,
  numberCell,
  numberColumnHeader,
  rowHeader,
  table,
  textLink,
} from '../../styles';
import { SummaryTile } from '../../summary-tile';
import { AdminHeader } from '../admin-header';
import { RetryButton, type RetryTarget } from './retry-button';

export const generateMetadata = headingTitle('Deliveries');

const PATH = '/admin/deliveries';

/**
 * イベントの配信（検索の索引・フィード・通知への反映）と、意味検索の索引の状態。管理者だけが開ける。
 * 非公開のノートもあるので、題は出さずに ID だけを出す
 */
export default async function DeliveriesPage() {
  const t = await getTranslations('Deliveries');
  return (
    <main>
      <AdminHeader title={t('title')} />
      <section aria-labelledby="events">
        <h2 id="events" tabIndex={-1}>
          {t('events.title')}
        </h2>
        <ClientMessages names={['RetryDelivery']}>
          <SkeletonWhenSlow kind="page" content={Deliveries()} />
        </ClientMessages>
      </section>
      <section aria-labelledby="semantic-index">
        <h2 id="semantic-index" tabIndex={-1}>
          {t('semantic.title')}
        </h2>
        <ClientMessages names={['RetryDelivery']}>
          <SkeletonWhenSlow kind="page" content={SemanticSearch()} />
        </ClientMessages>
      </section>
    </main>
  );
}

/** 片方の状態を取れなくても、もう片方は見せる */
const SectionFailed = ({ label }: { label: string }) => (
  <ListFailed label={label} continued={false} firstPath={PATH} />
);

async function Deliveries() {
  const [t, words] = await Promise.all([getTranslations('Deliveries'), getNoteWords()]);
  const api = await serverApi();
  const deliveries = await sectionForAdminPage(PATH, api.admin.deliveries.get());
  if (deliveries === null) return <SectionFailed label={t('events.title')} />;
  const { pending, retrying, quarantined, oldestPendingAt, failed } = deliveries;
  return (
    <>
      <Tiles>
        <SummaryTile label={t('events.pending')} value={pending} />
        <SummaryTile label={t('events.retrying')} value={retrying} />
        <SummaryTile label={t('events.quarantined')} value={quarantined} />
        <SummaryTile label={t('events.oldest')} value={oldest(oldestPendingAt, t, words)} />
      </Tiles>
      {failed.length === 0 ? (
        <EmptyState>{t('events.noFailures')}</EmptyState>
      ) : (
        <FailureTable
          label={t('events.failures')}
          columns={[t('events.event'), t('events.target')]}
        >
          {failed.map(({ id, type, target, ...failure }) => (
            <tr key={id}>
              <th scope="row" className={rowHeader}>
                {t(`type.${EVENT_TYPES[type]}`)}
              </th>
              <td className={dataCell}>
                {/* ID が長いので折り返し、右端の「操作」を隠さない */}
                <div className="min-w-[12em] whitespace-normal">
                  <Target target={target} />
                </div>
              </td>
              <FailureCells
                failure={failure}
                retry={{ kind: 'event', id }}
                headingId="events"
                label={t('events.delivery', {
                  type: t(`type.${EVENT_TYPES[type]}`),
                  id: target.id,
                })}
              />
            </tr>
          ))}
        </FailureTable>
      )}
    </>
  );
}

async function SemanticSearch() {
  const [t, words] = await Promise.all([getTranslations('Deliveries'), getNoteWords()]);
  const api = await serverApi();
  const index = await sectionForAdminPage(PATH, api.admin.semanticIndex.get());
  if (index === null) return <SectionFailed label={t('semantic.title')} />;
  if (!index.configured) return <EmptyState>{t('semantic.notConfigured')}</EmptyState>;
  const { pending, quarantined, oldestPendingAt, failed } = index;
  const reason = unfinishedReason(index, t);
  return (
    <>
      <Tiles>
        <SummaryTile label={t('semantic.index')} value={t(`state.${index.state}`)} />
        <SummaryTile label={t('semantic.pending')} value={pending} />
        <SummaryTile label={t('semantic.quarantined')} value={quarantined} />
        <SummaryTile label={t('semantic.oldest')} value={oldest(oldestPendingAt, t, words)} />
      </Tiles>
      {reason !== null && <p>{reason}</p>}
      {failed.length === 0 ? (
        <EmptyState>{t('semantic.noFailures')}</EmptyState>
      ) : (
        <FailureTable label={t('semantic.failures')} columns={[t('semantic.note')]}>
          {failed.map(({ noteId, ...failure }) => (
            <tr key={noteId}>
              <th scope="row" className={rowHeader}>
                <Link href={`/admin/notes/${noteId}`}>{noteId}</Link>
              </th>
              <FailureCells
                failure={failure}
                retry={{ kind: 'embedding', id: noteId }}
                headingId="semantic-index"
                label={t('semantic.embedding', { noteId })}
              />
            </tr>
          ))}
        </FailureTable>
      )}
    </>
  );
}

type ConfiguredIndex = Extract<SemanticIndex, { configured: true }>;

/** 索引をまだ使えないわけ。使えるか、状態の名前だけで分かるなら null */
function unfinishedReason(
  { state, initialBuild }: ConfiguredIndex,
  t: Words<'Deliveries'>,
): string | null {
  switch (state) {
    case 'ready':
    case 'notStarted':
      return null;
    case 'building':
      return t('buildingReason', { remaining: initialBuild.remaining });
    case 'tooManyQuarantined':
      return t('quarantinedReason', {
        quarantined: initialBuild.quarantined,
        quarantineLimit: initialBuild.quarantineLimit,
      });
  }
}

/** イベントの種類の、文言（Deliveries の type）での名前。文言の名前に「.」は使えない */
const EVENT_TYPES = {
  'note.revision_created': 'revisionCreated',
  'note.published': 'published',
  'note.visibility_changed': 'visibilityChanged',
  'note.status_changed': 'statusChanged',
  'note.first_shared': 'firstShared',
  'note.owner_changed': 'ownerChanged',
  'note.trashed': 'trashed',
  'note.restored': 'restored',
  'note.purged': 'purged',
  'note.liked': 'liked',
  'comment.posted': 'commentPosted',
  'comment.edited': 'commentEdited',
  'comment.liked': 'commentLiked',
  'attachment.content_read': 'contentRead',
  'attachment.deleted': 'attachmentDeleted',
} as const satisfies Record<FailedDelivery['type'], string>;

const oldest = (at: string | null, t: Words<'Deliveries'>, { formatDateTime }: NoteWords) =>
  at === null ? t('none') : formatDateTime(at);

function Tiles({ children }: { children: ReactNode }) {
  return <dl className="m-0 mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">{children}</dl>;
}

/** 失敗したものの一覧。columns は何が失敗したかの列で、そのあとに FailureCells の列が続く */
function FailureTable({
  label,
  columns,
  children,
}: {
  /** 表を横に送る枠の名前 */
  label: string;
  columns: string[];
  children: ReactNode;
}) {
  const t = useTranslations('Deliveries');
  return (
    <ScrollArea label={label}>
      <table className={table}>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col" className={columnHeader}>
                {column}
              </th>
            ))}
            <th scope="col" className={numberColumnHeader}>
              {t('attempts')}
            </th>
            <th scope="col" className={columnHeader}>
              {t('reason')}
            </th>
            <th scope="col" className={columnHeader}>
              {t('nextAttempt')}
            </th>
            <th scope="col" className={columnHeader}>
              {t('actions')}
            </th>
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </ScrollArea>
  );
}

function FailureCells({
  failure: { attempts, reason, nextAttemptAt },
  retry,
  headingId,
  label,
}: {
  failure: Pick<FailedDelivery, 'attempts' | 'reason' | 'nextAttemptAt'>;
  retry: RetryTarget;
  /** 一覧の見出しの id */
  headingId: string;
  /** 再実行するものの名前 */
  label: string;
}) {
  const t = useTranslations('Deliveries');
  const { formatDateTime } = useNoteWords();
  return (
    <>
      <td className={numberCell}>{attempts}</td>
      <td className={dataCell}>{reason}</td>
      <td className={dataCell}>
        {nextAttemptAt === null ? (
          <span className={badge}>{t('quarantined')}</span>
        ) : (
          <time dateTime={nextAttemptAt}>{formatDateTime(nextAttemptAt)}</time>
        )}
      </td>
      <td className={dataCell}>
        {nextAttemptAt === null && (
          <RetryButton target={retry} label={label} headingId={headingId} />
        )}
      </td>
    </>
  );
}

function Target({ target: { kind, id } }: Pick<FailedDelivery, 'target'>) {
  const t = useTranslations('Deliveries');
  switch (kind) {
    case 'note':
      return t.rich('targetOf.note', {
        id,
        a: (label) => (
          <Link href={`/admin/notes/${id}`} className={textLink}>
            {label}
          </Link>
        ),
      });
    case 'comment':
      return t('targetOf.comment', { id });
    case 'attachment':
      return t('targetOf.attachment', { id });
  }
}
