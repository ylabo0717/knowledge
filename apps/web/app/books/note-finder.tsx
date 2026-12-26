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
} from '../../components/ui/combobox';
import { browserApi, type NoteSummary } from '../../lib/api';
import { suggestionMatch } from '../../lib/header-search';
import { DEFAULT_NOTE_EMOJI } from '../../lib/note-emoji';
import { useNoteWords } from '../../lib/use-note-words';
import { OutdatedMark } from '../outdated-mark';

/** 候補の 1 件。value は送る ID、label は欄が読み上げる名前 */
interface Candidate {
  value: string;
  label: string;
  note: NoteSummary;
}

/** 一度に読む候補の数 */
const SEARCH_LIMIT = 20;

/** 本に入れるノートを探す欄。選ぶと onChoose を呼び、続けて探せるよう打った文字を消す。もう入っているノート（chosen）は候補に出さない */
export function NoteFinder({
  chosen,
  onChoose,
}: {
  chosen: ReadonlySet<string>;
  onChoose: (note: NoteSummary) => void;
}) {
  const t = useTranslations('BookForm');
  const { displayTitle, authorName } = useNoteWords();
  const search = useAsyncOptions<Candidate>(
    async (text, { signal }) => {
      const q = text.trim();
      // もう入っているノートばかりのページなら、入れられるノートが見つかるまで続きを読む
      let cursor: string | undefined;
      do {
        const { results, nextCursor } = await browserApi.search(
          { q, match: suggestionMatch(q), limit: SEARCH_LIMIT, cursor },
          { signal },
        );
        const addable = results.filter(({ id }) => !chosen.has(id));
        if (addable.length > 0) {
          return addable.map((note) => ({ value: note.id, label: displayTitle(note.title), note }));
        }
        cursor = nextCursor ?? undefined;
      } while (cursor !== undefined);
      return [];
    },
    { minLength: 1 },
  );
  const candidates = search.items.filter(({ value }) => !chosen.has(value));

  return (
    // 候補を選ばずに Enter を押しても、本の保存にしない。欄そのもので止めると候補を選ぶ Enter も効かなくなるので、外側で止める
    // biome-ignore lint/a11y/noStaticElementInteractions: 欄から上がってきたイベントを止めるだけで、操作する所ではない
    <div onKeyDown={(event) => event.key === 'Enter' && event.preventDefault()}>
      <Combobox
        // 選んだノートは上の並びに出すので、欄は何も選んでいないままにする。multiple は、選んだら打った文字を消し、続けて探せるようにするため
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
          aria-label={t('add')}
          placeholder={t('placeholder')}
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
