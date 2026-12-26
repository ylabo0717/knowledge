'use client';

import { MENTION_CANDIDATES_MAX } from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import { useEffect, useLayoutEffect, useRef } from 'react';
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
import { XIcon } from '../../components/ui/icons';
import { type ApiClient, browserApi, type NoteDraft } from '../../lib/api';
import { useNoteWords } from '../../lib/use-note-words';
import { hint, tagList, touchTarget } from '../styles';
import { UserAvatar } from '../user-avatar';

/** 候補の 1 人。value は送るユーザー名、label は欄が読み上げる名前 */
interface Candidate {
  value: string;
  label: string;
  user: Awaited<ReturnType<ApiClient['users']['list']>>['users'][number];
}

/** 欄に出す候補の数 */
const CANDIDATE_LIMIT = 10;

/**
 * 持ち主がノートごとに選ぶ人の一覧と、足す欄。kind は、公開範囲「指定した人だけ」の読める人（書く画面の公開の確認と、読む画面の公開範囲の欄）か、
 * 共同編集者（読む画面の公開範囲の欄）。
 * 名前かユーザー名を打つと候補（GET /users。自分と無効になった人は出ない）を出し、選ぶと足す。× で外す。
 * 保存は onChoose に任せ、保存できた一覧（people）だけを見せる（保存できていない人を、選んだ人として見せない）。
 * 保存を待つ間（busy）に選んだ人は覚えておき、終わったら順に送る（続けて選んでも取りこぼさない）
 */
export function PeoplePicker({
  kind,
  people,
  busy,
  onChoose,
}: {
  kind: 'Readers' | 'CoEditors';
  people: NoteDraft['readers'];
  busy: boolean;
  /** 送れば true。ほかの変更を送っていて送れなければ false を返し、選んだ人は busy が終わるまで待たせる */
  onChoose: (handle: string, chosen: boolean) => boolean;
}) {
  const t = useTranslations('PeoplePicker');
  const tKind = useTranslations(kind);
  const { authorName } = useNoteWords();
  const root = useRef<HTMLElement>(null);
  const removed = useRef<number | null>(null);
  const waiting = useRef<{ handle: string; chosen: boolean }[]>([]);
  const search = useAsyncOptions<Candidate>(
    async (text, { signal }) =>
      (
        await browserApi.users.list({ q: text.trim(), limit: MENTION_CANDIDATES_MAX }, { signal })
      ).users.map((user) => ({ value: user.handle, label: user.displayName, user })),
    { minLength: 1 },
  );
  const isChosen = (handle: string) => people.some((person) => person.handle === handle);
  const candidates = search.items.filter(({ value }) => !isChosen(value)).slice(0, CANDIDATE_LIMIT);

  function choose(handle: string, chosen: boolean) {
    waiting.current.push({ handle, chosen });
    if (!busy) sendNext();
  }
  /** 待たせている選択を 1 つ送る。待つ間に同じ人をもう一度選んでいて、もうそのとおりになっているものは飛ばす */
  function sendNext() {
    for (const { handle, chosen } of [...waiting.current]) {
      const needed = isChosen(handle) !== chosen;
      if (needed && !onChoose(handle, chosen)) return;
      waiting.current.shift();
      if (!needed) continue;
      if (!chosen) removed.current = people.findIndex((person) => person.handle === handle);
      return;
    }
  }
  useEffect(() => {
    if (!busy) sendNext();
  });

  // 外した人の × は消えるので、フォーカスを次の人の ×（なければ前の人、だれもいなければ足す欄）へ移す
  // biome-ignore lint/correctness/useExhaustiveDependencies: 一覧が変わったときだけ移す
  useLayoutEffect(() => {
    const index = removed.current;
    removed.current = null;
    if (index === null || document.activeElement !== document.body) return;
    const rest = root.current?.querySelectorAll<HTMLElement>('li button') ?? [];
    const next = rest[Math.min(index, rest.length - 1)];
    (next ?? root.current?.querySelector<HTMLElement>('input'))?.focus();
  }, [people]);

  /** 候補がないわけ。読んだ数が上限なら、読んでいない人の中に選んでいない人がいるかもしれない */
  const emptyReason =
    search.items.length === 0
      ? 'none'
      : search.items.length < MENTION_CANDIDATES_MAX
        ? 'already'
        : 'tooMany';

  return (
    <section ref={root} aria-label={tKind('title')} className="grid gap-2">
      <p className="m-0 text-meta text-muted">
        {tKind('title')} {/* 足した・外したことを、読み上げでも分かるようにする */}
        <span role="status">
          {people.length === 0 ? tKind('empty') : t('count', { count: people.length })}
        </span>
      </p>
      {people.length > 0 && (
        <ul className={`${tagList} m-0`}>
          {people.map((person) => (
            <li
              key={person.id}
              className="flex min-w-0 items-center gap-1.5 rounded-full border border-border bg-bg py-0.5 pr-1 pl-1.5 text-meta"
            >
              <UserAvatar user={person} />
              <span className="wrap-anywhere min-w-0">
                {authorName(person)} <span className="text-muted">@{person.handle}</span>
              </span>
              <button
                type="button"
                className={`inline-flex cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0.5 text-muted hover:bg-accent-soft hover:text-accent ${touchTarget}`}
                aria-label={t('remove', { name: authorName(person) })}
                data-agent-confirm={tKind('agentRemove', { name: authorName(person) })}
                onClick={() => choose(person.handle, false)}
              >
                <XIcon />
              </button>
            </li>
          ))}
        </ul>
      )}
      <Combobox
        // 選んだ人は上の一覧に出すので、欄は何も選んでいないままにする。multiple は、選んだら打った文字を消し、続けて探せるようにするため
        multiple
        value={[]}
        onValueChange={([handle]) => handle !== undefined && choose(handle, true)}
        items={candidates}
        filter={false}
        status={search.status}
        onQueryChange={(q, details) => search.setQuery(q, { composing: details.composing })}
      >
        <ComboboxInput
          className="box-border w-full min-w-0"
          aria-label={tKind('add')}
          placeholder={t('placeholder')}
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
                  data-agent-confirm={tKind('agentAdd', { name: authorName(user) })}
                >
                  <UserAvatar user={user} />
                  <span className="min-w-0 truncate">{authorName(user)}</span>
                  <span className="min-w-0 truncate text-meta text-muted">@{user.handle}</span>
                </ComboboxItem>
              ))
            }
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      <p className={`${hint} m-0`}>{tKind('guide')}</p>
    </section>
  );
}
