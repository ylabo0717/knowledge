'use client';

import { SEARCH_QUERY_MAX_LENGTH } from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import { type ReactNode, useEffect, useState } from 'react';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandLinkItem,
  CommandList,
  CommandStatus,
} from '../components/ui/command';
import {
  createDialogController,
  Dialog,
  DialogClose,
  DialogContent,
  DialogFieldTrigger,
  DialogTitle,
} from '../components/ui/dialog';
import { CalendarIcon, PenIcon, SearchIcon } from '../components/ui/icons';
import { useShortcut, useShortcutHint } from '../components/ui/shortcuts';
import type { Words } from '../i18n/words';
import { browserApi, type Note, type SearchResult } from '../lib/api';
import { bookPath, booksPath, DEFAULT_BOOK_EMOJI } from '../lib/books';
import {
  loadSuggestions,
  newNoteTitle,
  readableRecent,
  retryAfterFailure,
  SUGGESTION_LIMIT,
  type SuggestionGroup,
  type SuggestionSources,
  type Suggestions,
  suggestionLoader,
  suggestionMatch,
} from '../lib/header-search';
import { newNotePath, newSearchPath } from '../lib/note-display';
import { TODAY_NOTE_PATH } from '../lib/own-notes';
import { isReadingOff, recentReads } from '../lib/reading-marks';
import { readingStorage } from '../lib/reading-storage';
import { usageFrom, usageRank } from '../lib/usage';
import { headerSearchClosed, headerSearchShown } from '../lib/usage-recorder';
import { useNoteWords } from '../lib/use-note-words';
import { DraftSummary } from './draft-meta';
import { Highlighted } from './highlighted';
import { newNoteMove } from './new-note-link';
import { OutdatedMark } from './outdated-mark';
import { useSettledMove } from './settled-link';
import { TodayDate, useTodayNoteMove } from './today-note-link';
import { UserAvatar } from './user-avatar';

/** 最近読んだノートを出す数 */
const RECENT_LIMIT = 5;
/** 入力がこれだけ止まってから候補を読む（ミリ秒） */
const SUGGEST_DELAY_MS = 200;
const INPUT_ID = 'header-search-input';

/**
 * ヘッダーの検索。広い画面では入力欄に見えるボタン、狭い画面では虫眼鏡のボタンで、どちらも同じ検索のダイアログを開く。
 * Ctrl+K（Apple の機器では Command+K）でも開く。文字を入力している所（入力欄・書く画面の本文・コメント）ではキーを奪わない。
 * 閉じると開く前にフォーカスのあった所へ戻る
 */
export function HeaderSearch() {
  const t = useTranslations('HeaderSearch');
  const [dialog] = useState(() => createDialogController());
  const [open, setOpen] = useState(false);
  // 保存できず移らなかったわけは、ダイアログを閉じたあとも出すので、中身の外に置く
  const write = useSettledMove(newNoteMove);
  const today = useSettledMove(useTodayNoteMove());
  // 移るのを止めて保存を待つと、選んだあとに閉じる onAction が呼ばれないので、ここで閉じる
  const closing =
    (onClick: SettledClick): SettledClick =>
    (event, href) => {
      onClick(event, href);
      if (event.defaultPrevented) dialog.close();
    };
  const hint = useShortcutHint('mod+k');
  useShortcut('mod+k', () => dialog.open(), { allowInInput: false, description: t('open') });
  return (
    <>
      <Dialog controller={dialog} open={open} onOpenChange={setOpen}>
        <DialogFieldTrigger
          aria-keyshortcuts={hint.ariaKeyshortcuts}
          className="min-h-10 min-w-10 justify-center px-2.5 sm:min-w-0 sm:max-w-xs sm:grow sm:basis-40 sm:justify-start sm:px-4"
        >
          <SearchIcon />
          <span className="sr-only sm:not-sr-only sm:mr-auto sm:whitespace-nowrap sm:text-meta">
            {t('search')}
          </span>
          {hint.text !== '' && (
            // 読み上げには aria-keyshortcuts で知らせるので、見た目の印はボタンの名前に入れない
            <span
              aria-hidden="true"
              className="hidden whitespace-nowrap rounded-tag border border-border px-1.5 text-label xl:inline"
            >
              {hint.text}
            </span>
          )}
        </DialogFieldTrigger>
        <DialogContent size="top" initialFocus={`#${INPUT_ID}`} {...usageFrom('header_search')}>
          {open && (
            <SearchPanel
              close={() => dialog.close()}
              onWrite={closing(write.onClick)}
              onToday={closing(today.onClick)}
            />
          )}
        </DialogContent>
      </Dialog>
      {write.alert}
      {today.alert}
    </>
  );
}

type SettledClick = ReturnType<typeof useSettledMove>['onClick'];

/** 開くたびに作り直す検索の中身。入力・候補・最近読んだノートは閉じると忘れる */
function SearchPanel({
  close,
  onWrite,
  onToday,
}: {
  close: () => void;
  /** 「『…』を書く」を押したとき。開いている書く画面の保存を待って、新しいノートを開く */
  onWrite: SettledClick;
  /** 「今日のメモ」を押したとき */
  onToday: SettledClick;
}) {
  const t = useTranslations('HeaderSearch');
  const { zone } = useNoteWords();
  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState<Suggestions | null>(null);
  const [recent, setRecent] = useState<Note[] | null>(null);
  const [loader] = useState(() => {
    const sources: SuggestionSources = {
      search: (q, match, limit) => browserApi.search({ q, match, limit }),
      drafts: async (q, match, limit) => (await browserApi.me.drafts({ q, match, limit })).drafts,
      books: (q, match, limit) => browserApi.books.list({ q, match, limit }),
      tags: retryAfterFailure(async () => (await browserApi.tags.list({})).tags),
      authors: async (q, limit) => (await browserApi.authors.list({ q, limit })).authors,
    };
    return suggestionLoader(
      (q) => loadSuggestions(sources, q, SUGGESTION_LIMIT),
      setSuggestions,
      SUGGEST_DELAY_MS,
      {
        setTimeout: (run, ms) => window.setTimeout(run, ms),
        clearTimeout: (handle) => window.clearTimeout(handle as number),
      },
    );
  });
  useEffect(() => () => loader.stop(), [loader]);

  // この端末で最近読んだノート。残さない設定なら何も読まない。題は端末に残していないので、読む人の権限で取り直す
  useEffect(() => {
    const storage = readingStorage();
    if (storage === null || isReadingOff(storage)) {
      setRecent([]);
      return;
    }
    let active = true;
    browserApi.me
      .get()
      .then((me) =>
        readableRecent(
          recentReads(storage, me.id, Date.now()),
          (id) => browserApi.notes.get({ id, format: 'none' }),
          RECENT_LIMIT,
        ),
      )
      .then(
        (notes) => {
          if (active) setRecent(notes);
        },
        () => {
          if (active) setRecent([]);
        },
      );
    return () => {
      active = false;
    };
  }, []);

  const q = query.trim();
  const current = suggestions !== null && suggestions.q === q ? suggestions : null;
  const newTitle = current && newNoteTitle(current);

  // 閉じたら、利用の記録に検索したことを送る。打つたびには送らない
  useEffect(() => headerSearchClosed, []);
  useEffect(() => {
    // Esc で閉じるときは先に入力が空になる。空にしただけなら、直前に出した候補の検索のまま残す
    if (q !== '') headerSearchShown(current && searchedNotes(current));
  }, [q, current]);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <DialogTitle>{t('search')}</DialogTitle>
        <DialogClose tone="default">{t('close')}</DialogClose>
      </div>
      <Command
        className="grid min-h-0 grid-rows-[auto_auto_minmax(0,1fr)] gap-2 [@media(max-height:26rem)]:gap-1"
        filter={false}
        query={query}
        onQueryChange={(next, details) => {
          setQuery(next);
          loader.typed(next, details.composing);
        }}
        onAction={close}
      >
        <CommandInput
          id={INPUT_ID}
          aria-label={t('inputLabel')}
          placeholder={t('placeholder')}
          maxLength={SEARCH_QUERY_MAX_LENGTH}
        />
        <CommandStatus>{q === '' || current === null ? '' : statusText(current, t)}</CommandStatus>
        {q === '' && recent !== null && recent.length === 0 && (
          <CommandEmpty>{t('guide')}</CommandEmpty>
        )}
        <CommandList>
          {q === '' ? (
            // 最近読んだノートが届いてから出し、あとから上に差し込まれて選んでいる候補がずれないようにする
            recent !== null && (
              <>
                {recent.length > 0 && (
                  <CommandGroup label={t('recent')}>
                    {recent.map((note) => (
                      <CommandLinkItem
                        key={note.id}
                        value={`recent:${note.id}`}
                        href={`/notes/${encodeURIComponent(note.id)}`}
                      >
                        <NoteLine note={note} />
                      </CommandLinkItem>
                    ))}
                  </CommandGroup>
                )}
                <CommandLinkItem value="today" href={TODAY_NOTE_PATH} onClick={onToday}>
                  <CalendarIcon />
                  <span>
                    {t('openToday', { zone })} <TodayDate />
                  </span>
                </CommandLinkItem>
              </>
            )
          ) : (
            <>
              <CommandLinkItem value="all" href={newSearchPath(q)}>
                <SearchIcon />
                <span className="grid min-w-0">
                  <span className="truncate">{t('searchAll', { q })}</span>
                  <span className="text-meta text-muted">{t('attachmentHint')}</span>
                </span>
              </CommandLinkItem>
              {current === null ? (
                <p aria-hidden="true" className="m-0 px-2 py-1 text-meta text-muted">
                  {t('loading')}
                </p>
              ) : (
                <Groups suggestions={current} />
              )}
              {newTitle !== null && (
                <CommandLinkItem
                  value="write"
                  href={newNotePath({ title: newTitle })}
                  onClick={onWrite}
                >
                  <PenIcon />
                  <span className="min-w-0 truncate">{t('write', { newTitle })}</span>
                </CommandLinkItem>
              )}
            </>
          )}
        </CommandList>
      </Command>
      {/* 指で操作する端末では、キーの説明は要らない */}
      <p className="m-0 text-meta text-muted pointer-coarse:hidden [@media(max-height:26rem)]:sr-only">
        {t('keys')}
      </p>
    </>
  );
}

/** 利用の記録に残す、探した言葉と記事の候補の件数。記事の候補を読み込めなかったら、探せていないので null */
function searchedNotes({ q, notes }: Suggestions): { q: string; results: number } | null {
  if (notes.kind === 'failed') return null;
  return { q, results: notes.items.length + (notes.otherNumbers?.length ?? 0) };
}

/** 読み上げる、候補の数と読み込めなかった群 */
function statusText(s: Suggestions, t: Words<'HeaderSearch'>): string {
  const count = (label: string, group: SuggestionGroup<unknown>) =>
    group.kind === 'shown'
      ? t('groupCount', { label, count: group.items.length })
      : t('groupMissing', { label });
  return [
    notesCount(s.notes, t),
    count(t('drafts'), s.drafts),
    count(t('books'), s.books),
    count(t('tags'), s.tags),
    count(t('people'), s.authors),
  ].reduce((first, second) => t('join', { first, second }));
}

function notesCount(notes: Suggestions['notes'], t: Words<'HeaderSearch'>): string {
  if (notes.kind === 'failed') return t('notesMissing');
  const count = notes.items.length;
  if (notes.hasMore && count > 0) return t('topNotes', { count });
  const otherCount = notes.otherNumbers?.length ?? 0;
  return otherCount === 0
    ? t('notesCount', { count })
    : t('notesCountWithOthers', { count, otherCount });
}

function NoteLine({
  note,
  excerpt,
}: {
  note: Pick<Note, 'title' | 'author' | 'status'>;
  /** 番号で探したときの本文の抜粋（題に番号がなくても、どの番号の記事かが見えるように）と、印を付ける正規表現 */
  excerpt?: { text: string; patterns: readonly string[] };
}) {
  const { displayTitle, authorName } = useNoteWords();
  return (
    <span className="grid min-w-0">
      <span className="truncate font-semibold">{displayTitle(note.title)}</span>
      {/* 長い題を切り詰めても見えるよう、印は題の行に置かない */}
      <span className="flex min-w-0 items-center gap-1.5 text-meta text-muted">
        <OutdatedMark status={note.status} />{' '}
        <span className="truncate">{authorName(note.author)}</span>
      </span>
      {excerpt && (
        <span className="line-clamp-2 wrap-anywhere text-meta text-muted">
          <Highlighted text={excerpt.text} patterns={excerpt.patterns} />
        </span>
      )}
    </span>
  );
}

/**
 * 記事の候補の 1 件。番号で分けたとき（numbered）は抜粋を添え、番号が一致した記事の抜粋にだけ印を付ける
 * （ほかの番号の記事の ERR_420 に ERR_42 の印を付けない）
 */
function NoteSuggestion({
  note,
  rank,
  numbered,
  patterns,
}: {
  note: SearchResult;
  /** 記事の候補の上から何番目か */
  rank: number;
  numbered: boolean;
  patterns: readonly string[];
}) {
  return (
    <CommandLinkItem value={`note:${note.id}`} href={note.url} {...usageRank(rank)}>
      <NoteLine note={note} excerpt={numbered ? { text: note.excerpt, patterns } : undefined} />
    </CommandLinkItem>
  );
}

/** 読み込めなかった群には、すべての記事からの検索は使えることを添える */
function Failed({ label }: { label: string }) {
  const t = useTranslations('HeaderSearch');
  return <p className="m-0 px-2 py-1 text-meta text-muted">{t('groupFailed', { label })}</p>;
}

/** 候補の一群。読み込めなければその旨を、1 件もなければ何も出さない。failedLabel は、読み込めなかったときに群と違う名前で呼ぶもの、more は最後に置く、続きへのリンク */
function Group<T>({
  group,
  label,
  failedLabel = label,
  more,
  children,
}: {
  group: SuggestionGroup<T>;
  label: string;
  failedLabel?: string;
  more?: ReactNode;
  children: (item: T) => ReactNode;
}) {
  if (group.kind === 'failed') return <Failed label={failedLabel} />;
  if (group.items.length === 0) return null;
  return (
    <CommandGroup label={label}>
      {group.items.map(children)}
      {more}
    </CommandGroup>
  );
}

function Groups({ suggestions }: { suggestions: Suggestions }) {
  const t = useTranslations('HeaderSearch');
  const { authorName } = useNoteWords();
  const { q, notes, drafts, books, tags, authors } = suggestions;
  return (
    <>
      {notes.kind === 'failed' ? (
        <Failed label={t('notes')} />
      ) : (
        <>
          {notes.items.length > 0 && (
            <CommandGroup label={t('notes')}>
              {notes.items.map((note, i) => (
                <NoteSuggestion
                  key={note.id}
                  note={note}
                  rank={i + 1}
                  numbered={notes.numbered}
                  patterns={notes.highlights}
                />
              ))}
            </CommandGroup>
          )}
          {/* 入力の途中で役立つ前方などの一致。番号が違うと分かるよう、群を分けて抜粋を添え、印は付けない */}
          {notes.otherNumbers && notes.otherNumbers.length > 0 && (
            <CommandGroup label={t('otherNumbers')}>
              {notes.otherNumbers.map((note, i) => (
                <NoteSuggestion
                  key={note.id}
                  note={note}
                  rank={notes.items.length + i + 1}
                  numbered
                  patterns={[]}
                />
              ))}
            </CommandGroup>
          )}
        </>
      )}
      <Group group={drafts} label={t('myDrafts')} failedLabel={t('drafts')}>
        {(draft) => (
          <CommandLinkItem
            key={draft.id}
            value={`draft:${draft.id}`}
            href={`/notes/${encodeURIComponent(draft.id)}/edit`}
          >
            <span className="grid min-w-0">
              <DraftSummary draft={draft} />
            </span>
          </CommandLinkItem>
        )}
      </Group>
      <Group
        group={books}
        label={t('books')}
        more={
          // 本の一覧には検索欄がなく、検索の結果のページは番号を全体で照合するので、番号の途中で一致した本の残りへは、ここからだけ行ける
          books.kind === 'shown' &&
          books.hasMore && (
            <CommandLinkItem value="books" href={booksPath({ q, match: suggestionMatch(q) })}>
              {t('allBooks')}
            </CommandLinkItem>
          )
        }
      >
        {(book) => (
          <CommandLinkItem key={book.id} value={`book:${book.id}`} href={bookPath(book.id)}>
            <span aria-hidden="true">{book.emoji ?? DEFAULT_BOOK_EMOJI}</span>
            <span className="grid min-w-0">
              <span className="truncate font-semibold">{book.title}</span>
              <span className="truncate text-meta text-muted">{authorName(book.author)}</span>
            </span>
          </CommandLinkItem>
        )}
      </Group>
      <Group group={tags} label={t('tags')}>
        {(tag) => (
          <CommandLinkItem
            key={tag.name}
            value={`tag:${tag.name}`}
            href={`/tags/${encodeURIComponent(tag.name)}`}
          >
            <span className="min-w-0 truncate">{tag.name}</span>
            <span className="ml-auto shrink-0 text-meta text-muted">
              {t('count', { count: tag.count })}
            </span>
          </CommandLinkItem>
        )}
      </Group>
      <Group group={authors} label={t('people')}>
        {(author) => (
          <CommandLinkItem
            key={author.id}
            value={`author:${author.handle}`}
            href={`/users/${encodeURIComponent(author.handle)}`}
          >
            <UserAvatar user={author} />
            <span className="min-w-0 truncate">
              {author.displayName}{' '}
              <span className="ml-1 text-meta text-muted">@{author.handle}</span>
            </span>
            <span className="ml-auto shrink-0 text-meta text-muted">
              {t('count', { count: author.count })}
            </span>
          </CommandLinkItem>
        )}
      </Group>
    </>
  );
}
