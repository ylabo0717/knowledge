'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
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
import { browserApi } from '../lib/api';
import { retryAfterFailure } from '../lib/header-search';
import { tagOfParam, tagParam } from '../lib/note-display';
import { authorOptions, type FilterOption, tagOptions } from '../lib/search-filters';

/** 欄ごとに出す候補の数 */
const OPTION_LIMIT = 10;

/** 候補の欄の中身。読み込み中・読めなかった・候補の数を知らせ、候補を名前と件数で並べる */
function Options({ what }: { what: string }) {
  const t = useTranslations('FilterFields');
  return (
    <ComboboxContent>
      <ComboboxStatus>
        {(state) =>
          state.status === 'error'
            ? t('failed', { what })
            : state.loading
              ? t('loading', { what })
              : state.count > 0
                ? t('found', { what, count: state.count })
                : ''
        }
      </ComboboxStatus>
      <ComboboxEmpty>
        {(state) =>
          state.empty && !state.loading && state.query.trim() !== ''
            ? t('none', { trim: state.query.trim(), what })
            : null
        }
      </ComboboxEmpty>
      <ComboboxList>
        {(state) =>
          (state.items as FilterOption[]).map((option) => (
            <ComboboxItem key={option.value} value={option.value} label={option.label}>
              <span className="min-w-0 truncate">{option.label}</span>
              <span className="ml-auto shrink-0 text-meta text-muted">
                {t('count', { count: option.count })}
              </span>
            </ComboboxItem>
          ))
        }
      </ComboboxList>
    </ComboboxContent>
  );
}

/**
 * 書いた人の欄。表示名かユーザー名を打つと候補（GET /authors）を表示名と @ユーザー名で並べ、選ぶとその人のユーザー名を author で送る。
 * 候補から選ばない文字は送らない（表示名では絞れないので、確定はユーザー名で行う）。label は URL の author の人の名前（欄の初めの文字）
 */
export function AuthorField({ author, label }: { author: string; label: string }) {
  const t = useTranslations('FilterFields');
  // 欄に出す名前。選んだ候補が次の入力で候補から消えても、選んだ人の名前のまま出す
  const [labels] = useState(() => new Map(author === '' ? [] : [[author, label]]));
  const options = useAsyncOptions<FilterOption>(async (q, { signal }) => {
    const found = await authorOptions(
      q,
      async (text) =>
        (await browserApi.authors.list({ q: text, limit: OPTION_LIMIT }, { signal })).authors,
    );
    for (const option of found) labels.set(option.value, option.label);
    return found;
  });
  return (
    <Combobox
      name="author"
      defaultValue={author === '' ? null : author}
      itemToLabel={(handle) => labels.get(handle) ?? `@${handle}`}
      items={options.items}
      filter={false}
      status={options.status}
      onQueryChange={(q, details) => options.setQuery(q, { composing: details.composing })}
    >
      <ComboboxInput
        className="min-w-0 flex-1"
        aria-label={t('authorLabel')}
        placeholder={t('authorPlaceholder')}
      />
      <Options what={t('author')} />
    </Combobox>
  );
}

/**
 * タグの欄。打つと候補（GET /tags を名前で絞る）を件数と並べ、選ぶとそのタグを tag で送る。
 * タグは名前そのものなので、候補にない文字もそのまま送れる。送る値は URL に載せる形（tagParam）で、欄にはそれが指すタグ（tagOfParam）を出す
 */
export function TagField({ tag }: { tag: string }) {
  const t = useTranslations('FilterFields');
  // タグの一覧は欄を開いている間 1 度だけ読み、読めなかったら次の入力で読み直す
  const [readTags] = useState(() =>
    retryAfterFailure(async () => (await browserApi.tags.list({})).tags),
  );
  const options = useAsyncOptions<FilterOption>((q) => tagOptions(q, readTags, OPTION_LIMIT));
  return (
    <Combobox
      name="tag"
      defaultValue={tag === '' ? null : tagParam(tag)}
      itemToLabel={tagOfParam}
      allowCustomValue
      items={options.items}
      filter={false}
      status={options.status}
      onQueryChange={(q, details) => options.setQuery(q, { composing: details.composing })}
    >
      <ComboboxInput
        className="min-w-0 flex-1"
        aria-label={t('tagLabel')}
        placeholder={t('tagPlaceholder')}
      />
      <Options what={t('tag')} />
    </Combobox>
  );
}
