'use client';

import { MENTION_CANDIDATES_MAX } from '@knowledge/contract';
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
import { type ApiClient, browserApi } from '../../lib/api';
import { useNoteWords } from '../../lib/use-note-words';
import { UserAvatar } from '../user-avatar';

export type PersonCandidate = Awaited<ReturnType<ApiClient['users']['list']>>['users'][number];

/** 候補の 1 人。value は送るユーザー名、label は欄が読み上げる名前 */
interface Candidate {
  value: string;
  label: string;
  user: PersonCandidate;
}

/** 欄に出す候補の数 */
const CANDIDATE_LIMIT = 10;

/**
 * 人を 1 人選ぶ欄。名前かユーザー名を打つと候補（GET /users。自分と無効になった人は出ない）を出し、選ぶと onSelect を呼ぶ。
 * 選んだ人は欄に残さない。isChosen に当たる人は候補に出さない。confirmText は、候補を選ぶ AI エージェントに確かめる文で、
 * 選ぶだけでは何も変わらない（あとで確定する）なら渡さない
 */
export function PersonSearch({
  label,
  placeholder,
  confirmText,
  isChosen,
  onSelect,
}: {
  label: string;
  placeholder: string;
  confirmText?: (name: string) => string;
  isChosen: (handle: string) => boolean;
  onSelect: (user: PersonCandidate) => void;
}) {
  const t = useTranslations('PeoplePicker');
  const { authorName } = useNoteWords();
  const search = useAsyncOptions<Candidate>(
    async (text, { signal }) =>
      (
        await browserApi.users.list({ q: text.trim(), limit: MENTION_CANDIDATES_MAX }, { signal })
      ).users.map((user) => ({ value: user.handle, label: user.displayName, user })),
    { minLength: 1 },
  );
  const candidates = search.items.filter(({ value }) => !isChosen(value)).slice(0, CANDIDATE_LIMIT);

  /** 候補がないわけ。読んだ数が上限なら、読んでいない人の中に選んでいない人がいるかもしれない */
  const emptyReason =
    search.items.length === 0
      ? 'none'
      : search.items.length < MENTION_CANDIDATES_MAX
        ? 'already'
        : 'tooMany';

  return (
    <Combobox
      // 選んだ人は使う側が出すので、欄は何も選んでいないままにする。multiple は、選んだら打った文字を消し、続けて探せるようにするため
      multiple
      value={[]}
      onValueChange={([handle]) => {
        const found = candidates.find(({ value }) => value === handle);
        if (found !== undefined) onSelect(found.user);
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
              ? t('failed')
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
              ? t(emptyReason, { q: state.query.trim() })
              : null
          }
        </ComboboxEmpty>
        <ComboboxList>
          {(state) =>
            (state.items as Candidate[]).map(({ value, label, user }) => (
              <ComboboxItem
                key={value}
                value={value}
                label={label}
                data-agent-confirm={confirmText?.(authorName(user))}
              >
                <UserAvatar user={user} />
                <span className="grid min-w-0">
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="truncate">{authorName(user)}</span>
                    <span className="truncate text-meta text-muted">@{user.handle}</span>
                  </span>
                  {user.affiliation && (
                    <span className="truncate text-meta text-muted">{user.affiliation}</span>
                  )}
                </span>
              </ComboboxItem>
            ))
          }
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
