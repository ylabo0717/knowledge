'use client';

import { SEARCH_QUERY_MAX_LENGTH } from '@knowledge/contract';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { type ReactNode, useId, useRef, useState, useTransition } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '../../components/ui/button';
import { useAsyncOptions } from '../../components/ui/combobox';
import { EyeOffIcon, NotebookIcon, PlusIcon, SearchIcon } from '../../components/ui/icons';
import { Input } from '../../components/ui/input';
import { Tabs, TabsList, TabsPanel, TabsTab } from '../../components/ui/tabs';
import { TagIcon } from '../../components/ui/tag-icon';
import { browserApi, type MyFollows } from '../../lib/api';
import { useApiErrorText } from '../../lib/api-error-message';
import {
  applyChoice,
  choiceOf,
  choicesFor,
  type FollowChoice,
  type FollowFailure,
  type FollowRow,
  type FollowSubject,
  followFailure,
  followRows,
  reconcile,
  subjectKey,
} from '../../lib/follows';
import { matchingTags, retryAfterFailure } from '../../lib/header-search';
import { noteCardPath, tagPath, userPath } from '../../lib/note-display';
import { sendNoteMute } from '../../lib/note-mutes';
import { sendFollow } from '../../lib/send-follow';
import { useNoteWords } from '../../lib/use-note-words';
import { FollowAlert } from '../follow-alert';
import { hint } from '../styles';
import { UserAvatar } from '../user-avatar';

/** 検索の結果に出す、人とタグそれぞれの数 */
const FOUND_LIMIT = 10;
/** 「すべて表示」を押すまでに並べる行の数 */
const LIST_LIMIT = 10;

const rowList = 'm-0 list-none divide-y divide-border p-0';

/** 検索の結果の 1 件。count はタグの付いた読めるノートの数 */
interface Found {
  target: FollowSubject;
  count?: number;
}

/** API が返した状態を行に反映する */
type OnChosen = (target: FollowSubject, choice: FollowChoice | null) => void;

/**
 * 設定の「フォローとミュート」。人とタグを検索してその場でフォロー・ミュートし、いましているものをタブに分けて並べ、解除もできる。
 * ミュートしたノートも並べる（ミュートするのはトップのカードと読む画面から）。
 * フォロー・ミュートの状態は rows だけが持ち、検索の結果のボタンもここから引く。
 * follows は読み込めなければ null。出したあとの読み直しに失敗したときは、いまの行のまま続ける
 */
export function FollowsSection({
  follows,
  initialTab = 'follow',
}: {
  follows: MyFollows | null;
  /** 初めに開くタブ */
  initialTab?: FollowChoice | undefined;
}) {
  const t = useTranslations('Follows');
  const router = useRouter();
  const [rows, setRows] = useState(follows && followRows(follows));
  const [synced, setSynced] = useState(follows);
  const [refreshing, startRefresh] = useTransition();
  // 続けて押すと、前に始めた読み直しの古い一覧が先に届く。押した結果を戻さないよう、最後の読み直しが届くまで合わせない
  if (follows !== synced && !refreshing) {
    setSynced(follows);
    if (follows !== null) setRows(reconcile(rows ?? [], follows));
  }
  return (
    <section aria-labelledby="follows">
      <h3 id="follows">{t('title')}</h3>
      {rows === null ? (
        <p className={hint}>{t('failed')}</p>
      ) : (
        <>
          <p className={`${hint} mt-0`}>{t('guide')}</p>
          <SearchOrList
            rows={rows}
            initialTab={initialTab}
            onChosen={(target, choice) => {
              setRows((now) => applyChoice(now ?? [], target, choice));
              startRefresh(() => router.refresh());
            }}
          />
        </>
      )}
    </section>
  );
}

/** 検索欄と、その下の中身。検索する言葉があれば結果を、なければいましているものの一覧を出す */
function SearchOrList({
  rows,
  initialTab,
  onChosen,
}: {
  rows: FollowRow[];
  initialTab: FollowChoice;
  onChosen: OnChosen;
}) {
  const t = useTranslations('Follows');
  const [tab, setTab] = useState(initialTab);
  // タグの一覧は 1 度だけ読み、読めなかったら次の入力で読み直す
  const [readTags] = useState(() =>
    retryAfterFailure(async () => (await browserApi.tags.list({})).tags),
  );
  const search = useAsyncOptions<Found>(
    async (text, { signal }) => {
      const q = text.trim();
      const [{ users }, tags] = await Promise.all([
        browserApi.users.list({ q, limit: FOUND_LIMIT }, { signal }),
        readTags(),
      ]);
      return [
        ...users.map((user): Found => ({ target: { kind: 'author', ...user } })),
        ...matchingTags(tags, q, FOUND_LIMIT).map(
          ({ name, count }): Found => ({ target: { kind: 'tag', tag: name }, count }),
        ),
      ];
    },
    { minLength: 1 },
  );
  const q = search.query.trim();
  // 読み込み中は前の結果を出したままにし、読めなければ、いまの言葉の結果に見えないよう消す
  const found = search.status === 'error' ? [] : search.items;
  const statusText = () => {
    if (q === '') return '';
    if (search.status === 'loading') return t('searching');
    if (search.status === 'error') return t('searchFailed');
    return found.length === 0 ? t('none', { q }) : t('found', { count: found.length });
  };
  return (
    <>
      <div className="relative">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
        <Input
          type="search"
          className="box-border w-full pl-10"
          aria-label={t('search')}
          placeholder={t('search')}
          maxLength={SEARCH_QUERY_MAX_LENGTH}
          onInput={({ currentTarget, nativeEvent }) =>
            search.setQuery(currentTarget.value, { composing: nativeEvent.isComposing })
          }
          // 変換を確定したあとに入力のイベントが来ないブラウザーがある
          onCompositionEnd={({ currentTarget }) => search.setQuery(currentTarget.value)}
        />
      </div>
      <p role="status" className="wrap-anywhere my-3 text-meta text-muted empty:my-0">
        {statusText()}
      </p>
      {q === '' ? (
        <FollowTabs rows={rows} tab={tab} onTab={setTab} onChosen={onChosen} />
      ) : (
        (['author', 'tag'] as const).map((kind) => (
          <FoundGroup
            key={kind}
            label={t(kind === 'author' ? 'people' : 'tags')}
            found={found.filter(({ target }) => target.kind === kind)}
            rows={rows}
            onChosen={onChosen}
          />
        ))
      )}
    </>
  );
}

/** 検索の結果の、人かタグのまとまり。なければ見出しも出さない */
function FoundGroup({
  label,
  found,
  rows,
  onChosen,
}: {
  label: string;
  found: Found[];
  rows: FollowRow[];
  onChosen: OnChosen;
}) {
  const headingId = useId();
  if (found.length === 0) return null;
  return (
    <>
      <h4 id={headingId} className="mt-4 mb-0 text-meta text-muted">
        {label}
      </h4>
      <ul aria-labelledby={headingId} className={rowList}>
        {found.map(({ target, count }) => (
          <FollowItem
            key={subjectKey(target)}
            target={target}
            choice={choiceOf(rows, target)}
            count={count}
            onChosen={onChosen}
          />
        ))}
      </ul>
    </>
  );
}

/** いましているものの一覧。フォロー中とミュート中をタブで切り替える。件数には、解除して残している行を数えない */
function FollowTabs({
  rows,
  tab,
  onTab,
  onChosen,
}: {
  rows: FollowRow[];
  tab: FollowChoice;
  onTab: (tab: FollowChoice) => void;
  onChosen: OnChosen;
}) {
  const t = useTranslations('Follows');
  const panel = useRef<HTMLDivElement>(null);
  const other = useRef<HTMLButtonElement>(null);
  return (
    <Tabs value={tab} onValueChange={(next) => next !== null && onTab(next)}>
      <div className="mt-4">
        <TabsList aria-label={t('title')}>
          {(['follow', 'mute'] as const).map((choice) => (
            <TabsTab key={choice} value={choice} ref={choice === tab ? undefined : other}>
              {t(choice === 'follow' ? 'following' : 'muted', {
                count: rows.filter((row) => row.on && row.listed === choice).length,
              })}
            </TabsTab>
          ))}
        </TabsList>
      </div>
      <TabsPanel key={tab} value={tab} ref={panel}>
        <FollowList
          rows={rows.filter((row) => row.listed === tab)}
          empty={t(tab === 'follow' ? 'noFollowing' : 'noMuted')}
          onChosen={(target, choice) => {
            // 入れ替えた行は、押したボタンごともう一方のタブへ移る。フォーカスが外れないよう、移った先のタブに渡す
            if (
              choice !== null &&
              choice !== tab &&
              panel.current?.contains(document.activeElement)
            )
              other.current?.focus();
            onChosen(target, choice);
          }}
        />
      </TabsPanel>
    </Tabs>
  );
}

/** 一覧の行の並び。多ければ初めの LIST_LIMIT 行だけを出し、残りは「すべて表示」で出す */
function FollowList({
  rows,
  empty,
  onChosen,
}: {
  rows: FollowRow[];
  empty: string;
  onChosen: OnChosen;
}) {
  const t = useTranslations('Follows');
  const [all, setAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const showAll = () => {
    flushSync(() => setAll(true));
    // 押したボタンは消えるので、続きの先頭の行にフォーカスを移す
    list.current?.children[LIST_LIMIT]?.querySelector('a')?.focus();
  };
  if (rows.length === 0) return <p className={hint}>{empty}</p>;
  return (
    <>
      <ul ref={list} className={rowList}>
        {(all ? rows : rows.slice(0, LIST_LIMIT)).map(({ target, listed, on }) => (
          <FollowItem
            key={subjectKey(target)}
            target={target}
            choice={on ? listed : null}
            listed={listed}
            onChosen={onChosen}
          />
        ))}
      </ul>
      {!all && rows.length > LIST_LIMIT && (
        <Button size="small" onClick={showAll}>
          {t('showAll', { count: rows.length })}
        </Button>
      )}
    </>
  );
}

/** 行に出す、相手の名前・行き先・アイコン・名前の下の 1 行（なければ null） */
function useFace(target: FollowSubject): {
  name: string;
  href: string;
  icon: ReactNode;
  detail: string | null;
} {
  const { authorName, displayTitle } = useNoteWords();
  switch (target.kind) {
    case 'tag':
      return {
        name: target.tag,
        href: tagPath(target.tag),
        icon: (
          <RoundIcon>
            <TagIcon tag={target.tag} />
          </RoundIcon>
        ),
        detail: null,
      };
    case 'author':
      return {
        name: authorName(target),
        href: userPath(target.handle),
        icon: <UserAvatar user={target} size="medium" />,
        // 無効になった人は名前を「退職者」にしているので、ユーザー名も出さない
        detail: target.disabled ? null : `@${target.handle}`,
      };
    case 'note':
      return {
        name: displayTitle(target.title),
        href: noteCardPath({ id: target.id, published: true }),
        icon: (
          <RoundIcon>
            <NotebookIcon />
          </RoundIcon>
        ),
        detail: authorName(target.author),
      };
  }
}

/** 人のアイコンと同じ大きさの、丸い地に置くアイコン */
function RoundIcon({ children }: { children: ReactNode }) {
  return (
    <span className="grid size-9 shrink-0 place-items-center rounded-full bg-subtle-bg">
      {children}
    </span>
  );
}

/** 人・タグ・ノートの 1 行。一覧と検索の結果で同じものを使う。ボタンは押したときではなく、API が返した状態で変わる */
function FollowItem({
  target,
  choice,
  listed,
  count,
  onChosen,
}: {
  target: FollowSubject;
  choice: FollowChoice | null;
  /** 一覧の行なら、並べている方（choice が null なら、解除したもの） */
  listed?: FollowChoice;
  count?: number | undefined;
  onChosen: OnChosen;
}) {
  const t = useTranslations('Follows');
  const tFollow = useTranslations('Follow');
  const { name, href, icon, detail } = useFace(target);
  const errorText = useApiErrorText();
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<FollowFailure | null>(null);
  const { kind } = target;
  const want = choice === null;
  // フォロー・ミュートしていれば、その解除だけ
  const actions = choice === null ? choicesFor(target) : [choice];

  const press = async (action: FollowChoice) => {
    setSending(true);
    setFailure(null);
    try {
      const on =
        target.kind === 'note'
          ? await sendNoteMute(target.id, want)
          : await sendFollow(target, action, want);
      // null は、同じノートを前に出した画面から送っている途中だったとき（送らなかった）
      if (on === null) return;
      // biome-ignore lint/plugin: 開発者に向けた文で、画面には出ない
      if (on !== want) throw new Error('送った状態と違う状態が返った');
      onChosen(target, on ? action : null);
    } catch (error) {
      setFailure(followFailure(error, action, want, tFollow, errorText));
    } finally {
      setSending(false);
    }
  };

  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center gap-3">
        {icon}
        {/* 名前の幅が足りなければ、ボタンを次の行へ送る */}
        <div className="min-w-0 grow basis-16">
          <Link
            href={href}
            // ノートの題は長いことがあるので、狭い画面で行が縦に伸びすぎないよう 2 行で切る
            className={`wrap-anywhere font-bold text-fg ${kind === 'note' ? 'line-clamp-2' : ''}`}
          >
            {name}
          </Link>
          {detail !== null && <Detail>{detail}</Detail>}
          {count !== undefined && <Detail>{t('notes', { count })}</Detail>}
        </div>
        <div className="ml-auto flex flex-wrap justify-end gap-2">
          {actions.map((action) => (
            // 同じ操作のする・解除は同じボタンのままにし、押したあともフォーカスを残す
            <Button
              key={action}
              size="small"
              className="max-sm:pl-3.5"
              // いちばん押してほしい操作だけを目立たせ、解除と見分けられるようにする
              tone={want && action === 'follow' ? 'primary' : 'default'}
              disabled={sending}
              aria-label={t(want ? 'nameOf' : 'undoNameOf', { kind, name, action })}
              onClick={() => press(action)}
            >
              {/* 狭い画面では、名前の幅を残すためアイコンを省く */}
              {want &&
                (action === 'follow' ? (
                  <PlusIcon className="max-sm:hidden" />
                ) : (
                  <EyeOffIcon className="max-sm:hidden" />
                ))}
              {want ? tFollow(action) : t('undo', { action })}
            </Button>
          ))}
          {actions.length === 0 && listed && (
            <span className="text-meta text-muted">
              {tFollow(listed === 'mute' ? 'unmuted' : 'unfollowed')}
            </span>
          )}
        </div>
      </div>
      {failure !== null && <FollowAlert failure={failure} />}
    </li>
  );
}

/** 名前の下の、薄い字の 1 行 */
function Detail({ children }: { children: ReactNode }) {
  return <p className="m-0 truncate text-meta text-muted">{children}</p>;
}
