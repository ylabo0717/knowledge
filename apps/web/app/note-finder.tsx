'use client';

import { useTranslations } from 'next-intl';
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxStatus,
  useAsyncOptions,
} from '../components/ui/combobox';
import { browserApi, type SearchResult } from '../lib/api';
import { suggestionMatch } from '../lib/header-search';
import { DEFAULT_NOTE_EMOJI } from '../lib/note-emoji';
import { revisionPagePath } from '../lib/revision-display';
import { useNoteWords } from '../lib/use-note-words';
import { OutdatedMark } from './outdated-mark';
import { textLink } from './styles';

/** 候補の 1 件。value は送る ID、label は欄が読み上げる名前 */
interface Candidate {
  value: string;
  label: string;
  note: SearchResult;
}

/** 一度に読む候補の数 */
const SEARCH_LIMIT = 20;

/**
 * ノートを検索して選ぶ欄。選ぶと onChoose を呼び、続けて探せるよう打った文字を消す。もう選んだノートなど（excluded）は候補に出さない。
 */
export function NoteFinder({
  label,
  placeholder,
  excluded,
  onChoose,
}: {
  label: string;
  placeholder: string;
  excluded: ReadonlySet<string>;
  onChoose: (note: SearchResult) => void;
}) {
  const t = useTranslations('NoteFinder');
  const { displayTitle, authorName } = useNoteWords();
  const search = useAsyncOptions<Candidate>(
    async (text, { signal }) => {
      const q = text.trim();
      // 選べないノートばかりのページなら、選べるノートが見つかるまで続きを読む
      let cursor: string | undefined;
      do {
        const { results, nextCursor } = await browserApi.search(
          { q, match: suggestionMatch(q), limit: SEARCH_LIMIT, cursor },
          { signal },
        );
        const selectable = results.filter(({ id }) => !excluded.has(id));
        if (selectable.length > 0) {
          return selectable.map((note) => ({
            value: note.id,
            label: numberedTitle(note, displayTitle),
            note,
          }));
        }
        cursor = nextCursor ?? undefined;
      } while (cursor !== undefined);
      return [];
    },
    { minLength: 1 },
  );
  const candidates = search.items.filter(({ value }) => !excluded.has(value));

  return (
    // 候補を選ばずに Enter を押しても、外側のフォームを送らない。欄そのもので止めると候補を選ぶ Enter も効かなくなるので、外側で止める
    // biome-ignore lint/a11y/noStaticElementInteractions: 欄から上がってきたイベントを止めるだけで、操作する所ではない
    <div onKeyDown={(event) => event.key === 'Enter' && event.preventDefault()}>
      <Combobox
        // 選んだノートは使う側が出すので、欄は何も選んでいないままにする。multiple は、選んだら打った文字を消し、続けて探せるようにするため
        multiple
        value={[]}
        onValueChange={([id]) => {
          const found = candidates.find(({ value }) => value === id);
          if (found) onChoose(found.note);
        }}
        items={candidates}
        filter={false}
        status={search.status}
        onQueryChange={(q, details) => search.setQuery(q, { composing: details.composing })}
      >
        <ComboboxInput
          className="box-border w-full min-w-0"
          aria-label={label}
          placeholder={placeholder}
        />
        <ComboboxContent>
          <ComboboxStatus>
            {(state) =>
              state.status === 'error'
                ? t('searchFailed')
                : state.loading
                  ? t('searching')
                  : state.count > 0
                    ? t('found', { count: state.count })
                    : ''
            }
          </ComboboxStatus>
          <ComboboxEmpty>
            {(state) =>
              state.empty && !state.loading && state.query.trim() !== ''
                ? t('noneFound', { q: state.query.trim() })
                : null
            }
          </ComboboxEmpty>
          <ComboboxList>
            {(state) =>
              (state.items as Candidate[]).map(({ value, label, note }) => (
                <ComboboxItem key={value} value={value} label={label}>
                  <span aria-hidden="true">{note.emoji ?? DEFAULT_NOTE_EMOJI}</span>
                  <span className="grid min-w-0">
                    <span className="truncate">{label}</span>
                    {/* 狭い画面で題の幅を取らないよう、印と書いた人は題の下に置く */}
                    <span className="flex min-w-0 items-center gap-1.5 text-meta text-muted">
                      <OutdatedMark status={note.status} />{' '}
                      <span className="truncate">{authorName(note.author)}</span>
                    </span>
                    <span className="line-clamp-2 wrap-anywhere text-meta">{note.excerpt}</span>
                  </span>
                </ComboboxItem>
              ))
            }
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    </div>
  );
}

export function numberedTitle(
  note: Pick<SearchResult, 'number' | 'title'>,
  displayTitle: (title: string) => string,
) {
  return `#${note.number} ${displayTitle(note.title)}`;
}

/** 新たに選んだノートでは検索時の版を、保存済みの章では本が参照する最新版を開く。 */
export function SelectionLink({
  note,
  title,
}: {
  note: { id: string; revision?: number };
  title: string;
}) {
  const t = useTranslations('NoteFinder');
  const href =
    note.revision === undefined
      ? `/notes/${encodeURIComponent(note.id)}`
      : revisionPagePath(note.id, note.revision, 'full');
  return (
    <a
      className={textLink}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={t('open', { title })}
    >
      {title}
    </a>
  );
}
