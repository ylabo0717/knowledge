'use client';

import { safe } from '@orpc/client';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { Button } from '../components/ui/button';
import { Field, FieldLabel } from '../components/ui/field';
import { PenIcon, SaveIcon, TrashIcon, XIcon } from '../components/ui/icons';
import { Input } from '../components/ui/input';
import { Select } from '../components/ui/select';
import type { Words } from '../i18n/words';
import { browserApi } from '../lib/api';
import { focusStays } from '../lib/focus-stays';
import { type SearchQuery, searchPath } from '../lib/note-display';
import { pageFailure } from '../lib/page-failure';
import { isReadingOff } from '../lib/reading-marks';
import { readingStorage } from '../lib/reading-storage';
import {
  conditionsLabel,
  removeSavedSearch,
  renameSavedSearch,
  replaceSavedConditions,
  SAVED_SEARCH_LIMIT,
  type SavedSearch,
  type SavedSearchChange,
  sameConditions,
  savedConditionsOf,
  savedSearches,
  savedSearchTitle,
  saveSearch,
} from '../lib/saved-searches';
import { writtenIn } from '../lib/written-in';
import { ClientForm } from './client-form';
import { CopyLink } from './copy-link';
import { actions, hint, textLink } from './styles';

/**
 * この端末の保存した検索を読んだ結果（lib/saved-searches.ts）。reading は描いた直後でまだ読んでいない。
 * none はだれが見ているかを取れなかった（ログインしていない・通信の失敗。何も出さない）。
 * unavailable は端末で残さない設定か、ブラウザーがストレージを使わせない（保存できないが、検索はそのまま使える）
 */
type Loaded =
  | { kind: 'reading' }
  | { kind: 'none' }
  | { kind: 'unavailable' }
  | { kind: 'ready'; userId: string; searches: SavedSearch[] };

function readSaved(userId: string): Loaded {
  const storage = readingStorage();
  if (storage === null || isReadingOff(storage)) return { kind: 'unavailable' };
  return { kind: 'ready', userId, searches: savedSearches(storage, userId) };
}

/** 保存した検索の変更の結果の文。changed のときの文は操作ごとに渡す */
function changeMessage(
  result: SavedSearchChange,
  changed: string,
  t: Words<'SavedSearches'>,
): string {
  switch (result) {
    case 'changed':
      return changed;
    case 'missing':
      return t('missing');
    case 'duplicate':
      return t('duplicate');
    case 'off':
      return t('changeOff');
    case 'failed':
      return t('notStored');
  }
}

/**
 * この端末の保存した検索と、それを変える操作。読むのはだれが見ているかを取ってから（1 人分だけを残すため）で、
 * 変える前にはもう一度だれのセッションかを確かめ、読んだときと違えば（ほかのタブでログアウトした・別の人がログインした）変えない。
 * 戻る・進むで隠して残した画面をまた出すとエフェクトが動き直し、ほかの画面で保存した分も読み直す
 */
function useSavedSearches() {
  const t = useTranslations('SavedSearches');
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'reading' });
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    browserApi.me.get().then(
      (me) => {
        if (active) setLoaded(readSaved(me.id));
      },
      () => {
        if (active) setLoaded({ kind: 'none' });
      },
    );
    return () => {
      active = false;
    };
  }, []);

  /** run は端末の記録を変えて、結果の文を返す */
  const act = async (run: (storage: Storage, userId: string) => string): Promise<boolean> => {
    if (loaded.kind !== 'ready') return false;
    const me = await safe(browserApi.me.get());
    if (me.error !== null) {
      setMessage(pageFailure(me.error) === 'login' ? t('userChanged') : t('checkFailed'));
      return false;
    }
    if (me.data.id !== loaded.userId) {
      setMessage(t('userChanged'));
      return false;
    }
    const storage = readingStorage();
    if (storage === null) {
      setLoaded({ kind: 'unavailable' });
      return false;
    }
    setMessage(run(storage, loaded.userId));
    setLoaded(readSaved(loaded.userId));
    return true;
  };
  return { loaded, message, act };
}

/**
 * 検索の結果のページの「この条件を保存」。押したときだけ、
 * いまの条件（続きの位置は除く）をこの端末に名前なし（条件から作った名前）で保存する。保存済みの条件なら、名前を変える・削除するを出し、
 * ほかの保存があれば、その保存の条件をいまの条件に変えられる。端末に残せないときは、そう書くだけで検索はそのまま使える。
 * 条件が変わったら作り直す（key）ので、前の条件での操作の結果は残らない
 */
export function SaveSearch({ query }: { query: SearchQuery }) {
  const t = useTranslations('SavedSearches');
  const tSearch = useTranslations('SearchConditions');
  const { loaded, message, act } = useSavedSearches();
  const [renaming, setRenaming] = useState(false);
  // 押したボタンは操作のあとに消える（保存すると「名前を変える」に替わるなど）ので、操作の行の最初のボタンにフォーカスを移す
  const actionRow = useRef<HTMLDivElement>(null);
  const [acted, setActed] = useState<{ stays: () => boolean } | null>(null);
  useEffect(() => {
    if (acted === null) return;
    // 1 回だけ使う。隠れた画面に「戻る」で来たときにも、この effect はやり直される
    setActed(null);
    // 画面に反映したあとで確かめる。待つ間に移った先が、消える欄の中のこともある
    if (acted.stays()) actionRow.current?.querySelector('button')?.focus();
  }, [acted]);
  const run = async (change: Parameters<typeof act>[0]) => {
    const stays = focusStays();
    const done = await act(change);
    if (done) setActed({ stays });
    return done;
  };
  const conditions = savedConditionsOf(query);
  if (conditions === null || loaded.kind === 'none') return null;
  // 読み込み後に結果が動く幅を抑えるため、保存ボタンの高さだけは先に空ける。リンクや説明の高さは端末の幅で変わる
  const row = 'mt-3 mb-4 grid min-h-8 gap-2 text-meta';
  if (loaded.kind === 'reading') return <div className={row} />;
  const link = (
    <>
      {conditions.scope === 'bookmarks' && <p className={`m-0 ${hint}`}>{t('personalScope')}</p>}
      <CopyLink label={t('link')} url={window.location.origin + searchPath(conditions)} />
    </>
  );
  if (loaded.kind === 'unavailable') {
    return (
      <section aria-label={t('section')} className={row}>
        <p className={`m-0 ${hint}`}>
          {t.rich('unavailable', {
            a: (text) => (
              <Link href="/settings#reading-records" className={textLink}>
                {text}
              </Link>
            ),
          })}
        </p>
        {link}
      </section>
    );
  }
  const current = loaded.searches.find((search) => sameConditions(search.conditions, conditions));
  const others = loaded.searches.filter((search) => search !== current);

  const save = () =>
    run((storage, userId) => {
      const result = saveSearch(storage, userId, conditions);
      switch (result.kind) {
        case 'saved':
          return t('saved');
        case 'already':
          return t('already');
        case 'full':
          return t('full', { count: SAVED_SEARCH_LIMIT });
        case 'off':
          return t('saveOff');
        case 'failed':
          return t('notStored');
      }
    });
  const remove = async (search: SavedSearch) => {
    const done = await run((storage, userId) =>
      changeMessage(
        removeSavedSearch(storage, userId, search.conditions),
        t('removed', { search: savedSearchTitle(search, tSearch) }),
        t,
      ),
    );
    // 同じ条件をまた保存したときに、名前の欄が開いたまま出ないようにする
    if (done) setRenaming(false);
  };
  const rename = (search: SavedSearch, name: string) =>
    act((storage, userId) =>
      changeMessage(renameSavedSearch(storage, userId, search.conditions, name), t('renamed'), t),
    );
  const replace = (target: SavedSearch) =>
    run((storage, userId) =>
      changeMessage(
        replaceSavedConditions(storage, userId, target.conditions, conditions),
        t('replaced'),
        t,
      ),
    );

  return (
    <section aria-label={t('section')} className={row}>
      <div ref={actionRow} className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {current === undefined ? (
          <Button size="small" onClick={save}>
            <SaveIcon />
            {t('save')}
          </Button>
        ) : (
          <>
            <span className="wrap-anywhere">
              {t('current', { current: savedSearchTitle(current, tSearch) })}
            </span>
            {!renaming && (
              <Button size="small" onClick={() => setRenaming(true)}>
                <PenIcon />
                {t('rename')}
              </Button>
            )}
            <Button size="small" tone="danger" onClick={() => remove(current)}>
              <TrashIcon />
              {t('remove')}
            </Button>
          </>
        )}
      </div>
      {current !== undefined && renaming && (
        <RenameForm
          search={current}
          onRename={(name) => rename(current, name)}
          onClose={(stays) => {
            setRenaming(false);
            setActed({ stays });
          }}
        />
      )}
      {current === undefined && others.length > 0 && (
        <ReplaceForm searches={others} onReplace={replace} />
      )}
      {link}
      <details className={hint}>
        <summary className="w-fit cursor-pointer">{t('about')}</summary>
        <p className="mt-2 mb-0">{t('aboutText')}</p>
      </details>
      <p role="status" className="m-0 wrap-anywhere">
        {message}
      </p>
    </section>
  );
}

/** 保存した検索の名前を変える欄。空にすると条件から作った名前に戻る。待つ間に名前を書き換えていれば、閉じずに残す */
function RenameForm({
  search,
  onRename,
  onClose,
}: {
  search: SavedSearch;
  onRename: (name: string) => Promise<boolean>;
  /** stays は、閉じる操作を始めたときのフォーカスを覚えたもの（focusStays） */
  onClose: (stays: () => boolean) => void;
}) {
  const t = useTranslations('SavedSearches');
  const tSearch = useTranslations('SearchConditions');
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const sent = writtenIn(formElement);
    const stays = focusStays();
    const done = await onRename(String(new FormData(formElement).get('name') ?? ''));
    if (done && writtenIn(formElement) === sent) onClose(stays);
  };
  return (
    <ClientForm onSubmit={submit} className="flex flex-wrap items-end gap-2">
      <Field>
        <FieldLabel>{t('name')}</FieldLabel>
        <Input
          name="name"
          defaultValue={search.name ?? ''}
          placeholder={conditionsLabel(search.conditions, tSearch)}
          maxLength={100}
          autoFocus
          className="w-full max-w-120"
        />
      </Field>
      <div className={actions}>
        <Button type="submit" size="small">
          <SaveIcon />
          {t('saveName')}
        </Button>
        <Button size="small" onClick={() => onClose(focusStays())}>
          <XIcon />
          {t('cancel')}
        </Button>
      </div>
    </ClientForm>
  );
}

/** ほかの保存の条件を、いまの条件に変える欄（保存した検索の条件の変更）。付けた名前は保つ */
function ReplaceForm({
  searches,
  onReplace,
}: {
  searches: SavedSearch[];
  onReplace: (search: SavedSearch) => Promise<boolean>;
}) {
  const t = useTranslations('SavedSearches');
  const tSearch = useTranslations('SearchConditions');
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const index = Number(new FormData(event.currentTarget).get('target'));
    const target = searches[index];
    if (target !== undefined) return onReplace(target);
  };
  return (
    <details>
      <summary className="w-fit cursor-pointer text-muted">{t('replace')}</summary>
      <ClientForm onSubmit={submit} className="mt-2 flex flex-wrap items-end gap-2">
        <Field>
          <FieldLabel>{t('replaceTarget')}</FieldLabel>
          <Select
            name="target"
            defaultValue="0"
            items={searches.map((search, index) => ({
              value: String(index),
              label: savedSearchTitle(search, tSearch),
            }))}
          />
        </Field>
        <Button type="submit" size="small">
          <SaveIcon />
          {t('replaceSubmit')}
        </Button>
      </ClientForm>
    </details>
  );
}

/**
 * トップの「保存した検索」。この端末に保存した検索を、保存した新しい順にリンクで並べる（開くといつも先頭のページから）。
 * 保存がなければ何も出さない。名前を付けた保存は、ポインターを載せると条件を出す（開いた検索の結果のページにも条件が出る）。
 * 名前の変更と削除は、開いた検索の結果のページで行う
 */
export function SavedSearchLinks() {
  const t = useTranslations('SavedSearches');
  const tSearch = useTranslations('SearchConditions');
  const { loaded } = useSavedSearches();
  const headingId = useId();
  if (loaded.kind !== 'ready' || loaded.searches.length === 0) return null;
  return (
    <section
      aria-labelledby={headingId}
      className="mt-4 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-meta"
    >
      <h2 id={headingId} className="m-0 text-meta font-normal text-muted">
        {t('title')}
      </h2>
      <ul className="m-0 flex list-none flex-wrap gap-x-3 gap-y-1 p-0">
        {loaded.searches.map((search) => (
          <li key={searchPath(search.conditions)} className="wrap-anywhere">
            <Link
              href={searchPath(search.conditions)}
              title={search.name === null ? undefined : conditionsLabel(search.conditions, tSearch)}
            >
              {savedSearchTitle(search, tSearch)}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
