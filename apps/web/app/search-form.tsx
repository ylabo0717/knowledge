import {
  type AiGeneratedFilter,
  DEFAULT_SEARCH_SCOPE,
  DEFAULT_SEARCH_SORT,
  DEFAULT_SEARCH_TARGET,
  SEARCH_QUERY_MAX_LENGTH,
  type SearchMatch,
  type SearchPeriod,
  type SearchScope,
  type SearchSort,
  type SearchTarget,
} from '@knowledge/contract';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useId } from 'react';
import { Button } from '../components/ui/button';
import { SearchIcon } from '../components/ui/icons';
import { Input } from '../components/ui/input';
import { Radio, RadioGroup } from '../components/ui/radio';
import { ClientMessages } from '../i18n/client-messages';
import { NEW_SEARCH_MATCH, NEW_SEARCH_TARGET, searchPath, tagParam } from '../lib/note-display';
import { matchChoices } from '../lib/search-display';
import { AuthorField, TagField } from './filter-fields';
import { ListForm } from './list-start';
import { actionLink, touchTarget } from './styles';

/** 探す言葉（q）の欄と「検索」のボタン。label は欄の読み上げと薄字の説明 */
export function SearchField({ q, label }: { q: string; label: string }) {
  const t = useTranslations('SearchForm');
  return (
    <div className="flex gap-2">
      <Input
        className="min-w-0 flex-1"
        type="search"
        name="q"
        defaultValue={q}
        aria-label={label}
        placeholder={label}
        maxLength={SEARCH_QUERY_MAX_LENGTH}
      />
      <Button type="submit">
        <SearchIcon />
        {t('search')}
      </Button>
    </div>
  );
}

/**
 * ノートの検索欄。送ると /search?q= の検索結果のページに移る。一致のしかた（match）はいつも送る。
 * 言葉は空でも送れ、書いた人かタグで絞っていれば、その条件で絞ったノートの一覧を出す（検索の結果のページ）。
 * filters なら一致のしかた（matchChoices）と、書いた人とタグの絞り込みの欄（候補から選ぶ）も出す（検索の結果のページ）。
 * match と target を渡さなければ、新しく探すときの既定（おすすめ。NEW_SEARCH_MATCH と、添付ファイルも含む。NEW_SEARCH_TARGET）で探す（人のページ・タグのページ・保存順のブックマーク）。更新順のブックマークは、更新順に対応する「すべての語」で探す。
 * author・tag を渡すと、その条件で絞った検索にし
 * （条件は見えない欄で送る）、その条件のまま検索の結果のページでほかの条件を足すリンクも出す。
 * sort・target・period（並び順・タイトルのみ・期間）は、既定と違えば見えない欄で送り、言葉を変えて探し直しても残す。
 * scope（探す範囲）も、ブックマーク内なら見えない欄で送る（検索の結果のページと、ブックマークの画面の検索欄）。
 * aiGenerated（AI 生成のノートを除く）も見えない欄で送る。切り替えは検索の結果のページの AiGeneratedSwitch で行う
 */
export function SearchForm({
  q = '',
  match = NEW_SEARCH_MATCH,
  author = '',
  authorLabel = '',
  tag = '',
  sort = DEFAULT_SEARCH_SORT,
  target = NEW_SEARCH_TARGET,
  period,
  scope = DEFAULT_SEARCH_SCOPE,
  aiGenerated,
  filters = false,
  label,
}: {
  q?: string;
  match?: SearchMatch;
  author?: string;
  /** author の人の名前（書いた人の欄の初めの文字。filters のときだけ使う） */
  authorLabel?: string;
  tag?: string;
  sort?: SearchSort;
  target?: SearchTarget;
  period?: SearchPeriod | undefined;
  scope?: SearchScope | undefined;
  aiGenerated?: AiGeneratedFilter | undefined;
  filters?: boolean;
  /** 検索欄の読み上げと薄字の説明 */
  label?: string;
}) {
  const t = useTranslations('SearchForm');
  const tSearch = useTranslations('SearchConditions');
  const matchLegend = useId();
  return (
    <ListForm action="/search" role="search" className="grid max-w-120 grid-cols-1 gap-2">
      <SearchField q={q} label={label ?? t('label')} />
      {filters ? (
        <>
          <fieldset className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 border-none p-0 text-meta">
            <legend id={matchLegend} className="float-left p-0 text-muted">
              {t('match')}
            </legend>
            <RadioGroup
              aria-labelledby={matchLegend}
              name="match"
              defaultValue={match}
              className="flex flex-wrap gap-x-3 gap-y-1 pointer-coarse:gap-y-0"
            >
              {matchChoices(match).map((value) => (
                <Radio
                  key={value}
                  value={value}
                  className={`flex items-center gap-1 ${touchTarget}`}
                >
                  {tSearch(`match.${value}`)}
                </Radio>
              ))}
            </RadioGroup>
          </fieldset>
          <div className="flex flex-wrap gap-2">
            <ClientMessages names={['FilterFields']}>
              <AuthorField author={author} label={authorLabel} />
              <TagField tag={tag} />
            </ClientMessages>
          </div>
          {target !== DEFAULT_SEARCH_TARGET && <input type="hidden" name="target" value={target} />}
          {period !== undefined && <input type="hidden" name="period" value={period} />}
        </>
      ) : (
        <>
          <input type="hidden" name="match" value={match} />
          <input type="hidden" name="target" value={target} />
          {author !== '' && <input type="hidden" name="author" value={author} />}
          {tag !== '' && <input type="hidden" name="tag" value={tagParam(tag)} />}
          {(author !== '' || tag !== '') && (
            <Link
              href={searchPath({
                q: '',
                match,
                author,
                tag,
                sort: DEFAULT_SEARCH_SORT,
                target,
              })}
              className={`${actionLink} w-fit text-meta`}
            >
              {t('filter')}
            </Link>
          )}
        </>
      )}
      {sort !== DEFAULT_SEARCH_SORT && <input type="hidden" name="sort" value={sort} />}
      {scope !== DEFAULT_SEARCH_SCOPE && <input type="hidden" name="scope" value={scope} />}
      {aiGenerated && <input type="hidden" name="aiGenerated" value={aiGenerated} />}
    </ListForm>
  );
}
