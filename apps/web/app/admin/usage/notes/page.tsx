import { USAGE_ITEMS_MAX } from '@knowledge/contract';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { ClientMessages } from '../../../../i18n/client-messages';
import type { UsageContent } from '../../../../lib/api';
import { forAdminPage, serverApi } from '../../../../lib/api-server';
import { usageTitle } from '../../../../lib/page-title';
import {
  duration,
  FEW_WRITERS,
  percent,
  seriesRange,
  signed,
  tagsToGrow,
  usagePath,
  usageView,
} from '../../../../lib/usage-display';
import { EmptyState } from '../../../empty-state';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';
import { columnHeader, numberCell, numberColumnHeader, rowHeader } from '../../../styles';
import { LongTable } from '../long-table';
import { dayBefore, FixedSummary, Panel, Periods, Tabs, Tile } from '../parts';
import { ThemeTable } from './theme-table';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const PAGE = '/admin/usage/notes';

export const generateMetadata = usageTitle('notes');

/**
 * 利用状況の「記事」。どのテーマと記事が読まれ、どのテーマの書き手が足りないかを見る。
 * 管理者だけが開ける
 */
export default async function UsageNotesPage({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('UsageParts');
  return (
    <main data-layout="wide">
      <h1>{t('title')}</h1>
      <SkeletonWhenSlow kind="page" content={Notes({ searchParams })} />
    </main>
  );
}

async function Notes({ searchParams }: { searchParams: SearchParams }) {
  const [t, tParts] = await Promise.all([
    getTranslations('UsageNotes'),
    getTranslations('UsageParts'),
  ]);
  const view = usageView(await searchParams);
  const path = usagePath(PAGE, view);
  const api = await serverApi();
  // 前の 28 日は、今回の始まりの日が分かりしだい読む
  const content = forAdminPage(path, api.usage.content({ limit: USAGE_ITEMS_MAX }));
  const contentBefore = content.then(({ from }) =>
    forAdminPage(path, api.usage.content({ to: dayBefore(from), limit: USAGE_ITEMS_MAX })),
  );
  const [series, now, earlier] = await Promise.all([
    forAdminPage(
      path,
      api.usage.series({ metric: 'reads', unit: view.unit, ...seriesRange(view) }),
    ),
    content,
    contentBefore,
  ]);
  // biome-ignore lint/plugin: 開発者に向けた文で、画面には出ない
  if (series.metric !== 'reads') throw new Error('頼んだ指標と違う推移が返った');
  if (series.recordedSince === null) {
    return (
      <>
        <Tabs page={PAGE} view={view} />
        <EmptyState>{tParts('empty')}</EmptyState>
      </>
    );
  }
  // 前の 28 日がまるごと記録にあるときだけ比べる
  const before = earlier.from >= series.recordedSince ? earlier : null;
  const readsBefore = new Map(before?.tags.items.map(({ tag, reads }) => [tag, reads]));
  // 途中の期間は少なく見えるので、推移には終わった期間だけを使う
  const trends = series.points
    .filter((p) => p.complete)
    .map((p) => new Map(p.tags.map(({ tag, reads }) => [tag, reads])));
  return (
    <>
      <Tabs page={PAGE} view={view} />
      <FixedSummary range={now} recordedSince={series.recordedSince}>
        <Tiles content={now} before={before} />
      </FixedSummary>
      <Periods cutoff={now.to} page={PAGE} view={view} series={series} />
      <Panel title={t('themes.title')} note={t('themes.note')}>
        {now.tags.items.length === 0 ? (
          <EmptyState>{t('themes.empty')}</EmptyState>
        ) : (
          <ClientMessages names={['ThemeTable', 'UsageTable']}>
            <ThemeTable
              label={t('themes.title')}
              cut={now.tags.total > now.tags.items.length}
              themes={now.tags.items.map((t) => {
                const readBefore = readsBefore.get(t.tag);
                return {
                  ...t,
                  trend: trends.map((reads) => reads.get(t.tag) ?? 0),
                  change: readBefore === undefined ? null : t.reads - readBefore,
                  perNote: t.reads / t.notes,
                };
              })}
            />
          </ClientMessages>
        )}
      </Panel>
      <div className="grid gap-x-4 md:grid-cols-2">
        <PopularNotes notes={now.notes} />
        <ThemesToGrow content={now} />
      </div>
    </>
  );
}

function Tiles({ content, before }: { content: UsageContent; before: UsageContent | null }) {
  const { published, readNotes, reads, likes, averageSeconds } = content;
  const t = useTranslations('UsageNotes');
  const tTable = useTranslations('UsageTable');
  return (
    <dl className="m-0 mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Tile label={t('readNotes.label')} value={t('readNotes.count', { count: readNotes })}>
        {t('readNotes.share', { published, percent: percent(readNotes, published) })}
      </Tile>
      <Tile label={t('reads.label')} value={t('reads.count', { count: reads })}>
        {before === null
          ? t('reads.rule')
          : t('reads.ruleCompared', { diff: signed(reads - before.reads) })}
      </Tile>
      <Tile
        label={t('time.label')}
        value={averageSeconds === null ? '−' : duration(averageSeconds, tTable)}
      >
        {averageSeconds !== null &&
          before !== null &&
          before.averageSeconds !== null &&
          t('time.compared', {
            diff: signed(Math.round(averageSeconds) - Math.round(before.averageSeconds)),
          })}
      </Tile>
      <Tile label={t('likes.label')} value={t('likes.count', { count: likes })}>
        {before && t('likes.compared', { diff: signed(likes - before.likes) })}
      </Tile>
    </dl>
  );
}

function PopularNotes({ notes: { total, items } }: { notes: UsageContent['notes'] }) {
  const t = useTranslations('UsageNotes');
  const tTable = useTranslations('UsageTable');
  const locale = useLocale();
  return (
    <Panel title={t('popular.title')} note={t('popular.note')}>
      {items.length === 0 ? (
        <EmptyState>{t('popular.empty')}</EmptyState>
      ) : (
        <LongTable
          label={t('popular.title')}
          cut={total > items.length}
          head={
            <>
              <th scope="col" className={columnHeader}>
                {t('popular.noteTitle')}
              </th>
              {(['reads', 'likes', 'time', 'characters'] as const).map((name) => (
                <th key={name} scope="col" className={numberColumnHeader}>
                  {t(`popular.${name}`)}
                </th>
              ))}
            </>
          }
          rows={items.map((note) => (
            <tr key={note.id}>
              <th scope="row" className={`${rowHeader} font-normal`}>
                <Link href={`/notes/${note.id}`}>{note.title}</Link>
              </th>
              <td className={numberCell}>{note.reads}</td>
              <td className={numberCell}>{note.likes}</td>
              <td className={numberCell}>
                {note.averageSeconds === null ? '−' : duration(note.averageSeconds, tTable)}
              </td>
              <td className={numberCell}>{note.characters.toLocaleString(locale)}</td>
            </tr>
          ))}
        />
      )}
    </Panel>
  );
}

function ThemesToGrow({ content }: { content: UsageContent }) {
  const t = useTranslations('UsageNotes');
  const tags = tagsToGrow(content);
  const { total, items } = content.tags;
  return (
    <Panel
      title={t('grow.title')}
      note={t('grow.note', {
        writers: FEW_WRITERS,
        cut: total > items.length ? 'yes' : 'no',
        count: items.length,
      })}
    >
      {tags.length === 0 ? (
        <EmptyState>{t('grow.none')}</EmptyState>
      ) : (
        <LongTable
          label={t('grow.title')}
          cut={false}
          head={
            <>
              <th scope="col" className={columnHeader}>
                {t('grow.tag')}
              </th>
              {(['perNote', 'notes', 'writers'] as const).map((name) => (
                <th key={name} scope="col" className={numberColumnHeader}>
                  {t(`grow.${name}`)}
                </th>
              ))}
            </>
          }
          rows={tags.map(({ tag, perNote, notes, writers }) => (
            <tr key={tag}>
              <th scope="row" className={`${rowHeader} font-normal`}>
                <Link href={`/tags/${encodeURIComponent(tag)}`}>{tag}</Link>
              </th>
              <td className={numberCell}>{perNote.toFixed(1)}</td>
              <td className={numberCell}>{notes}</td>
              <td className={numberCell}>{writers}</td>
            </tr>
          ))}
        />
      )}
    </Panel>
  );
}
