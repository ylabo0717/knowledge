import { ownNoteState, tagName } from '@knowledge/contract';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { Field, FieldLabel } from '../../../components/ui/field';
import { CheckSquareIcon, NotebookIcon, PenIcon } from '../../../components/ui/icons';
import { Input } from '../../../components/ui/input';
import { TagIcon } from '../../../components/ui/tag-icon';
import { ClientMessages } from '../../../i18n/client-messages';
import type { OwnNote, TagCount } from '../../../lib/api';
import { forPage, serverApi } from '../../../lib/api-server';
import { draftHeading } from '../../../lib/draft-display';
import { getNoteWords } from '../../../lib/get-note-words';
import { guidePath } from '../../../lib/help';
import { refusedText } from '../../../lib/note-display';
import { readBy } from '../../../lib/note-reach';
import {
  coEditorSearch,
  groupByUpdated,
  type OwnNotesQuery,
  openTasksPath,
  ownNoteLabels,
  ownNotesPath,
  ownNoteTime,
  sharedDraftText,
} from '../../../lib/own-notes';
import { sectionData } from '../../../lib/page-failure';
import { tagBar } from '../../../lib/tag-bar';
import { DEFAULT_TEXT_MATCH } from '../../../lib/text-search';
import { useNoteWords } from '../../../lib/use-note-words';
import { AgentEditedMark } from '../../agent-edited-mark';
import { EmptyState } from '../../empty-state';
import { Highlighted } from '../../highlighted';
import { ListForm, ListLink, ListStart } from '../../list-start';
import { OutdatedMark } from '../../outdated-mark';
import { ListFailed, Pager } from '../../paged-list';
import { RefusedQuery } from '../../refused-query';
import { SearchField } from '../../search-form';
import { SettledLink } from '../../settled-link';
import { aiBadge, badge, noteMeta, ownNotesShortcut, textLink } from '../../styles';
import { TodayNoteLink } from '../../today-note-link';
import { PinButton } from './pin-button';

/** 絞り込みに初めから並べる自分のタグの数 */
const SHOWN_TAGS = 10;

/** 自分のノートの検索欄・絞り込み・一覧。open は一覧の右で開いているノートの ID で、検索しても絞り込みや続きを選んでも開いたままにする */
export async function ownNotesView(
  query: OwnNotesQuery,
  open?: string,
): Promise<{ search: ReactNode; filters: ReactNode; list: ReactNode }> {
  const [t, { timeZone, zone }] = await Promise.all([getTranslations('OwnNotes'), getNoteWords()]);
  const here = ownNotesPath(query, open);
  const api = await serverApi();
  const { cursor, ...first } = query;
  const { state, tag, q } = query;
  const refused = q === undefined ? null : refusedText(q, query.match ?? DEFAULT_TEXT_MATCH);
  const [listed, counts] = await Promise.all([
    refused
      ? null
      : forPage(here, sectionData(api.me.notes.list({ match: DEFAULT_TEXT_MATCH, ...query }))),
    // 件数と自分のタグを取れなければ、それだけを出さない（一覧と状態の絞り込みはそのまま使える）
    forPage(here, sectionData(api.me.notes.counts())),
  ]);
  const now = new Date();
  // counts は 1 つの条件だけで絞った件数。押すとほかの条件と重なる所には、押した先の件数と合わないので出さない
  const unsearched = q === undefined && query.dailyDate === undefined;
  const stateCounts = unsearched && tag === undefined ? counts : null;
  const showsTagCounts = counts !== null && unsearched && state === 'all';
  // 共同編集のノートがない人には、使わない絞り込みを出さない。件数を取れなければ、ノートへ戻る道をなくさないよう出す
  const states = ownNoteState.options.filter(
    (value) => value !== 'co_editing' || state === value || counts?.co_editing !== 0,
  );
  const tagCounts = counts?.tags ?? [];
  // タグが多くても一覧が遠くならないよう、よく使うもの（と選んでいるもの）だけを並べ、残りは開いて選ぶ
  const ownTags = tagBar(tagCounts, { limit: SHOWN_TAGS, current: tag });
  // 選んだタグのノートがなくなっても（タグを外した、ゴミ箱に移したなど）、絞り込みを外せるよう残す
  const shownTags =
    tag === undefined || ownTags.some((item) => item.selected)
      ? ownTags
      : [...ownTags, { name: tagName(tag), count: 0, selected: true }];
  const otherTags = tagCounts.filter(({ name }) => !shownTags.some((shown) => shown.name === name));
  const hrefOfTag = (name: string | undefined) => ownNotesPath({ ...first, tag: name }, open);
  const search = <OwnNotesSearch query={first} open={open} />;
  const filters = (
    <>
      <div className="mb-3 flex flex-wrap md:grid">
        {/* 開いている間に時間帯が変わっても、添えた時間帯の名前と、日付・行き先をそろえる */}
        <ClientMessages names={[]}>
          <TodayNoteLink>{t('today', { zone })}</TodayNoteLink>
        </ClientMessages>
        <SettledLink
          href={openTasksPath(undefined, tag)}
          prefetch={false}
          refusal="tasks"
          className={ownNotesShortcut}
        >
          <CheckSquareIcon />
          {t('tasks')}
        </SettledLink>
      </div>
      <nav aria-label={t('filters')}>
        <FilterList>
          {states.map((value) => (
            <FilterLink
              key={value}
              href={ownNotesPath({ ...first, state: value }, open)}
              current={state === value}
              end={stateCounts && <FilterCount count={stateCounts[value]} />}
            >
              {t(`state.${value}`)}
            </FilterLink>
          ))}
        </FilterList>
        {shownTags.length > 0 && (
          <>
            <h2 className="mt-4 mb-1 px-3 text-label text-muted">{t('myTags')}</h2>
            <FilterList>
              {shownTags.map((item) => (
                <TagFilter
                  key={item.name}
                  tag={item}
                  selected={item.selected}
                  hrefOf={hrefOfTag}
                  showsCount={showsTagCounts}
                />
              ))}
            </FilterList>
            {otherTags.length > 0 && (
              <details className="mt-1">
                <summary className="px-3 py-1.5 text-meta text-muted">
                  {t('otherTags', { otherTags: otherTags.length })}
                </summary>
                <FilterList>
                  {otherTags.map((item) => (
                    <TagFilter
                      key={item.name}
                      tag={item}
                      selected={false}
                      hrefOf={hrefOfTag}
                      showsCount={showsTagCounts}
                    />
                  ))}
                </FilterList>
              </details>
            )}
          </>
        )}
      </nav>
    </>
  );
  /** 一覧の先頭。検索しても続きを開いても、替わった中身の前にフォーカスを移す */
  const listStart = (content: ReactNode) => (
    <ListStart at={ownNotesPath(query)} label={t('title')}>
      {content}
    </ListStart>
  );
  if (refused !== null) {
    const literalPath = ownNotesPath({ ...first, match: 'literal' }, open);
    const list = listStart(<RefusedQuery reason={refused} literalPath={literalPath} />);
    return { search, filters, list };
  }
  const firstPath = ownNotesPath(first, open);
  if (listed === null) {
    const list = listStart(
      <ListFailed label={t('title')} continued={cursor !== undefined} firstPath={firstPath} />,
    );
    return { search, filters, list };
  }
  const { notes, nextCursor, highlights } = listed;
  const sharedSearch = notes.length === 0 ? coEditorSearch(query, open) : null;
  // 件数を取れなければ、絞り込んでいない一覧が空かで決める
  const wroteNothing =
    counts === null
      ? state === 'all' && tag === undefined && unsearched
      : state !== 'co_editing' && counts.all === 0;
  const list = listStart(
    <>
      {q !== undefined && (
        <p className="wrap-anywhere mt-0">
          {t.rich('containing', {
            q,
            a: (text) => (
              <ListLink
                href={ownNotesPath({ state, tag, dailyDate: query.dailyDate }, open)}
                className={textLink}
              >
                {text}
              </ListLink>
            ),
          })}
        </p>
      )}
      {notes.some((note) => note.owner === null) && (
        <p className="text-meta text-muted">{t('pinScope')}</p>
      )}
      {notes.length === 0 ? (
        <EmptyState
          icon={<NotebookIcon />}
          action={{ href: '/notes/new', icon: <PenIcon />, label: t('write') }}
        >
          {sharedSearch !== null && <>{t('searchedOwn')} </>}
          {wroteNothing
            ? t.rich('empty', {
                a: (text) => (
                  <Link href={guidePath('publish')} className={textLink}>
                    {text}
                  </Link>
                ),
              })
            : t('noMatch')}
          {sharedSearch !== null && counts?.co_editing !== 0 && (
            <>
              {' '}
              <ListLink className={textLink} href={sharedSearch}>
                {t('searchShared')}
              </ListLink>
            </>
          )}
        </EmptyState>
      ) : (
        groupByUpdated(notes, now, timeZone).map((group) => (
          <section key={group.key} className="mb-5">
            <h2 className="mt-0 mb-2 px-1 text-meta text-muted">
              {t(`group.${group.key}`, { zone })}
            </h2>
            <ul className="m-0 list-none divide-y divide-border overflow-hidden rounded-card bg-bg p-0">
              {group.notes.map((note) => (
                <OwnNoteRow
                  key={note.id}
                  note={note}
                  highlights={highlights}
                  href={ownNotesPath(query, note.id)}
                  current={note.id === open}
                  now={now}
                />
              ))}
            </ul>
          </section>
        ))
      )}
      <Pager
        more={t('next')}
        next={nextCursor && ownNotesPath({ ...query, cursor: nextCursor }, open)}
        continued={cursor !== undefined}
        firstPath={firstPath}
      />
    </>,
  );
  return { search, filters, list };
}

/**
 * 自分のノートだけの検索欄。いまの状態とタグを保って、題や本文の言葉とメモの日付で絞る。
 * メモの日付は持ち主だけのものなので、共同編集では日付欄を出さない。
 * 一致のしかたと続きの位置は前の言葉のものなので送らず、いつも既定（DEFAULT_TEXT_MATCH）で先頭から探す
 */
function OwnNotesSearch({
  query: { state, tag, q, dailyDate, match },
  open,
}: {
  query: OwnNotesQuery;
  open?: string;
}) {
  const t = useTranslations('OwnNotes');
  const { zone } = useNoteWords();
  return (
    // 言葉や日付を外したとき、古い値が入力欄に残らないようにする。
    <ListForm
      key={JSON.stringify([q, dailyDate])}
      action={ownNotesPath({ state: 'all' }, open)}
      role="search"
      className="mb-4 max-w-120"
    >
      <SearchField q={q ?? ''} label={t('search')} />
      {state !== 'co_editing' && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-meta">
          <Field>
            <FieldLabel>{t('dailyFilter', { zone })}</FieldLabel>
            <Input
              type="date"
              name="dailyDate"
              className="min-w-0 max-w-full"
              min="1970-01-01"
              max="9999-12-31"
              defaultValue={dailyDate ?? ''}
            />
          </Field>
          {dailyDate && (
            <ListLink href={ownNotesPath({ state, tag, q, match }, open)} className={textLink}>
              {t('clearDaily')}
            </ListLink>
          )}
        </div>
      )}
      {state !== 'all' && <input type="hidden" name="state" value={state} />}
      {tag !== undefined && <input type="hidden" name="tag" value={tag} />}
    </ListForm>
  );
}

/** 絞り込みの並び。広い画面では一覧の左に縦に、狭い画面では一覧の上に折り返して並べる */
function FilterList({ children }: { children: ReactNode }) {
  return <ul className="m-0 flex list-none flex-wrap gap-1 p-0 md:grid">{children}</ul>;
}

/** 絞り込みの 1 つ。名前を左、end（件数か、外す印）を右に離して薄く出す（件数はタグの一覧と同じ） */
function FilterLink({
  href,
  current,
  label,
  end,
  children,
}: {
  href: string;
  current: boolean;
  /** 読み上げの名前。省けば中の文字 */
  label?: string;
  end?: ReactNode;
  children: ReactNode;
}) {
  return (
    <li>
      <Link
        href={href}
        aria-label={label}
        // 状態とタグの 2 つが同時に付く。page は、一覧の開いている行（list-pane.tsx がこれを探して見せる）だけに付ける
        aria-current={current ? 'true' : undefined}
        className={`flex items-center gap-3 rounded-control px-3 py-1.5 no-underline transition-colors hover:no-underline ${
          current ? 'bg-accent-soft font-bold text-accent' : 'text-fg hover:bg-bg'
        }`}
      >
        <span className="wrap-anywhere min-w-0">{children}</span>
        {end && <span className="ml-auto shrink-0 text-meta text-muted tabular-nums">{end}</span>}
      </Link>
    </li>
  );
}

function FilterCount({ count }: { count: number }) {
  return useTranslations('OwnNotes').rich('filterCount', {
    count,
    unit: (text) => <span className="sr-only">{text}</span>,
  });
}

/** タグの絞り込み。選んだタグには、トップの人気のタグ（tag-bar.tsx）と同じく × を付け、もう一度押すと外す */
function TagFilter({
  tag: { name, count },
  selected,
  hrefOf,
  showsCount,
}: {
  tag: TagCount;
  selected: boolean;
  /** そのタグで絞る（undefined ならタグで絞らない）一覧のパス */
  hrefOf: (name: string | undefined) => string;
  showsCount: boolean;
}) {
  const t = useTranslations('TagBar');
  return (
    <FilterLink
      href={hrefOf(selected ? undefined : name)}
      current={selected}
      label={selected ? t('remove', { name }) : undefined}
      end={
        selected ? <span aria-hidden="true">×</span> : showsCount && <FilterCount count={count} />
      }
    >
      <span className="flex items-center gap-1.5">
        <TagIcon tag={name} />
        <span className="min-w-0">{name}</span>
      </span>
    </FilterLink>
  );
}

/** 一覧の 1 行。題（なければ仮見出しか「無題」を弱い色で）・書き出し（検索したときは一致したところの抜粋。highlights は印を付ける正規表現）・日時・公開の状態。行を押すと、右（狭い画面では画面いっぱい）で開いて書ける。右上のボタンで一覧の先頭に留める。共同編集のノートでは、ボタンの代わりに持ち主の名前を出す */
function OwnNoteRow({
  note,
  highlights,
  href,
  current,
  now,
}: {
  note: OwnNote;
  highlights: readonly string[];
  href: string;
  current: boolean;
  now: Date;
}) {
  const t = useTranslations('OwnNotes');
  const tReach = useTranslations('NoteReach');
  const words = useNoteWords();
  const { aiLabel, formatDateTime } = words;
  const heading = draftHeading(note, words);
  const ai = aiLabel(note);
  const shared = sharedDraftText(note.coEditors, words);
  return (
    <li className="relative">
      <SettledLink
        href={href}
        refusal="otherNote"
        aria-current={current ? 'page' : undefined}
        className={`block py-3 pr-14 pl-5 no-underline -outline-offset-2 transition-colors hover:no-underline focus-visible:outline-2 focus-visible:outline-accent ${current ? 'bg-accent-soft forced-colors:border-l-4 forced-colors:border-accent' : 'hover:bg-subtle-bg'}`}
      >
        <span
          className={`block truncate font-semibold ${heading.untitled ? 'text-muted' : 'text-fg'}`}
        >
          {heading.text}
        </span>
        {note.dailyDate && (
          <span className="block text-meta font-semibold">
            {t('dailyLabel', { date: note.dailyDate })}
          </span>
        )}
        {shared && <span className="wrap-anywhere block text-meta font-semibold">{shared}</span>}
        {note.excerpt !== null ? (
          <span className="wrap-anywhere block text-meta text-muted">
            <Highlighted text={note.excerpt} patterns={highlights} />
          </span>
        ) : (
          note.opening !== null && (
            <span className="block truncate text-meta text-muted">{note.opening}</span>
          )
        )}
        <span className={`${noteMeta} mt-0.5`}>
          <span className="tabular-nums">#{note.number}</span>
          <time dateTime={note.updatedAt} title={formatDateTime(note.updatedAt)}>
            {ownNoteTime(note.updatedAt, now, words)}
          </time>
          {note.owner && (
            <span className="wrap-anywhere">
              {t('owner', { name: words.authorName(note.owner) })}
            </span>
          )}
          {/* 読まれていなければ 0 とは書かず、何も出さない */}
          {note.readers !== null && note.views !== null && note.readers > 0 && (
            <span className="font-semibold text-accent">
              {readBy({ readers: note.readers, views: note.views }, tReach)}
            </span>
          )}
          {note.inherited && !note.owner && <span className={badge}>{t('inherited')}</span>}
          {ownNoteLabels(note, t).map((label) => (
            <span key={label} className={badge}>
              {label}
            </span>
          ))}
          <OutdatedMark status={note.status} />
          <AgentEditedMark {...note} />
          {ai && (
            <span className={aiBadge} title={ai}>
              AI
            </span>
          )}
        </span>
      </SettledLink>
      {/* 留められるのは持ち主だけ */}
      {note.owner === null && (
        <span className="absolute top-2 right-2">
          <ClientMessages names={['PinButton']}>
            <PinButton id={note.id} name={heading.text} pinned={note.pinned} />
          </ClientMessages>
        </span>
      )}
    </li>
  );
}
