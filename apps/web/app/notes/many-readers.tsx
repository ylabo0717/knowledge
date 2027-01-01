'use client';

import { EMAIL_MAX_LENGTH, PEOPLE_MATCH_MAX } from '@knowledge/contract';
import { safe } from '@orpc/client';
import { useFormatter, useTranslations } from 'next-intl';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Field, FieldLabel } from '../../components/ui/field';
import { Textarea } from '../../components/ui/textarea';
import { type ApiClient, browserApi } from '../../lib/api';
import { isSurnameOf, splitPeople } from '../../lib/people-entries';
import { useNoteWords } from '../../lib/use-note-words';
import { actionButton, hint } from '../styles';

type Users = ApiClient['users'];
type Match = Awaited<ReturnType<Users['match']>>['matches'][number];
type Group = Awaited<ReturnType<ApiClient['me']['recentReaders']>>['groups'][number];
type FoundPerson = Group['readers'][number];

/** 1 人に決まったか（自分も、足さないと決まっている） */
const isSettled = ({ kind }: Match) => kind === 'one' || kind === 'self';

/** 前のノートのボタンに、名前を出す人数。残りは人数だけにする */
const NAMED = 3;

/**
 * 読める人をまとめて選ぶ欄。「まとめて追加」で開き、前に公開したノートと同じ人か、並べて入れた名前・ユーザー名・メールアドレスの人を足す。
 * 1 人に決まった人はすぐ onAdd に渡す。決まらない人（同じ名前の人がいる、見つからない）は欄に残し、選ぶか直すかしてもらう。
 * 欄に残っているものだけが、まだ足していない人。
 * onAdd は応答のあとにも呼ぶので、そのときの一覧に足すことを、渡す側が確かめる
 */
export function ManyReaders({
  isChosen,
  onAdd,
}: {
  isChosen: (handle: string) => boolean;
  onAdd: (people: FoundPerson[]) => void;
}) {
  const t = useTranslations('PeoplePicker.many');
  const [open, setOpen] = useState(false);
  const panel = useId();
  const inside = useRef<HTMLDivElement>(null);
  return (
    <div className="grid justify-items-start gap-2">
      <button
        type="button"
        className={actionButton}
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen(!open)}
      >
        {t('open')}
      </button>
      {/* 閉じても、入れた文字と選びかけの候補を残す */}
      <div id={panel} hidden={!open} className="w-full">
        <div ref={inside} tabIndex={-1} className="grid gap-3">
          {open && (
            <RecentReaders
              isChosen={isChosen}
              onAdd={(people) => {
                onAdd(people);
                // 押したボタンは消えるので、残る所へフォーカスを移す
                inside.current?.focus();
              }}
            />
          )}
          <PastedReaders isChosen={isChosen} onAdd={onAdd} />
        </div>
      </div>
    </div>
  );
}

/** 前に公開したノートと同じ人。もう全員を選んであるものは出さない */
function RecentReaders({ isChosen, onAdd }: Parameters<typeof ManyReaders>[0]) {
  const t = useTranslations('PeoplePicker.many');
  const format = useFormatter();
  const { authorName, displayTitle } = useNoteWords();
  const title = useId();
  const [groups, setGroups] = useState<Group[] | 'failed'>([]);
  useEffect(() => {
    const leaving = new AbortController();
    void safe(browserApi.me.recentReaders({}, { signal: leaving.signal })).then((result) => {
      if (!leaving.signal.aborted) setGroups(result.data?.groups ?? 'failed');
    });
    return () => leaving.abort();
  }, []);
  if (groups === 'failed') {
    return (
      <p role="alert" className={`${hint} m-0`}>
        {t('recentFailed')}
      </p>
    );
  }
  const rest = groups.filter(({ readers }) => readers.some(({ handle }) => !isChosen(handle)));
  return (
    <div className="grid gap-2 empty:hidden">
      {rest.length > 0 && (
        <>
          <p id={title} className="m-0 text-meta">
            {t('recent')}
          </p>
          <ul aria-labelledby={title} className="m-0 flex list-none flex-wrap gap-2 p-0">
            {rest.map(({ id, title, readers }) => {
              const names = readers.slice(0, NAMED).map(authorName);
              const more = readers.length - names.length;
              return (
                <li key={id}>
                  <Button size="small" onClick={() => onAdd(readers)}>
                    <span className="wrap-anywhere grid min-w-0 text-left">
                      <span>{displayTitle(title)}</span>
                      <span className="font-normal text-muted">
                        {format.list(more > 0 ? [...names, t('more', { count: more })] : names)}
                      </span>
                    </span>
                  </Button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

/** 並べて入れた人を探して足す欄 */
function PastedReaders({ isChosen, onAdd }: Parameters<typeof ManyReaders>[0]) {
  const t = useTranslations('PeoplePicker.many');
  const format = useFormatter();
  const { authorName } = useNoteWords();
  const [text, setText] = useState('');
  /** unsure は、ほかの人の姓かもしれず、探さなかった名前。added は新しく足した人数で、1 人に決まった人がいなければ null */
  const [found, setFound] = useState<
    { matches: Match[]; unsure: string[]; added: number | null } | 'searching' | 'failed'
  >({ matches: [], unsure: [], added: null });
  /** 探す間に外すこともあるので、足した人数は、応答が届いたときの一覧で数える */
  const isChosenNow = useRef(isChosen);
  useLayoutEffect(() => {
    isChosenNow.current = isChosen;
  });
  const root = useRef<HTMLDivElement>(null);
  const searching = found === 'searching';
  const { entries, maybeSurnames } = splitPeople(text);
  const matches = typeof found === 'string' ? [] : found.matches;
  /** 欄に残っているもののうち、決まらなかったもの。直すか消すと外れる */
  const unsettled = matches.filter(({ entry }) => entries.includes(entry));
  const missing = unsettled.filter(({ kind }) => kind === 'none');
  const unsure =
    typeof found === 'string' ? [] : found.unsure.filter((name) => entries.includes(name));

  async function add() {
    if (searching || entries.length === 0) return;
    setFound('searching');
    const results: Match[] = [];
    // 長すぎて名前でもアドレスでもないものは、送ると全部が断られるので、見つからないものとして残す
    const asked = entries.filter((entry) => entry.length <= EMAIL_MAX_LENGTH);
    for (let i = 0; i < asked.length; i += PEOPLE_MATCH_MAX) {
      const result = await safe(
        browserApi.users.match({ entries: asked.slice(i, i + PEOPLE_MATCH_MAX) }),
      );
      if (result.error !== null) {
        setFound('failed');
        return;
      }
      results.push(...result.data.matches);
    }
    const matchOf = (entry: string): Match =>
      results.find((match) => match.entry === entry) ?? { entry, kind: 'none', users: [] };
    // 続くアドレスの人の姓だと分かったものだけを除く。黙って除くと、並べた別の人が消えたことに気づけない
    const others = maybeSurnames.filter(
      (maybe) =>
        !entries.includes(maybe.name) &&
        !matchOf(maybe.address).users.some(({ displayName }) => isSurnameOf(maybe, displayName)),
    );
    const unsure = [...new Set(others.map(({ name }) => name))];
    const matches = entries.map(matchOf);
    // 名前とメールアドレスで、同じ人を 2 回入れていることがある
    const people = new Map(
      matches.filter(isSettled).flatMap(({ users }) => users.map((user) => [user.id, user])),
    );
    const added = [...people.values()].filter(({ handle }) => !isChosenNow.current(handle));
    onAdd(added);
    setText(
      [...matches.filter((match) => !isSettled(match)).map(({ entry }) => entry), ...unsure].join(
        '\n',
      ),
    );
    setFound({ matches, unsure, added: people.size > 0 ? added.length : null });
  }

  return (
    <div ref={root} tabIndex={-1} className="grid gap-2">
      <Field>
        <FieldLabel>{t('label')}</FieldLabel>
        <Textarea
          rows={3}
          value={text}
          placeholder={t('placeholder')}
          // 探している間に書き足すと、足した人を欄から消すときに混ざる
          readOnly={searching}
          onValueChange={setText}
        />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          size="small"
          disabled={searching || entries.length === 0}
          onClick={() => void add()}
        >
          {t('add')}
        </Button>
        <span role="status" className="text-meta text-muted">
          {searching
            ? t('searching')
            : found !== 'failed' && found.added !== null
              ? t('added', { count: found.added })
              : ''}
        </span>
      </div>
      <div role="alert" className="grid gap-1 text-meta empty:hidden">
        {found === 'failed' && <p className="m-0">{t('failed')}</p>}
        {missing.length > 0 && (
          <p className="wrap-anywhere m-0">
            {t('missing', { names: format.list(missing.map(({ entry }) => entry)) })}
          </p>
        )}
        {unsure.length > 0 && (
          <p className="wrap-anywhere m-0">{t('unsure', { names: format.list(unsure) })}</p>
        )}
        {matches.some(({ kind }) => kind === 'self') && <p className="m-0">{t('self')}</p>}
      </div>
      {unsettled
        .filter(({ kind }) => kind === 'some')
        .map(({ entry, users }) => (
          <fieldset key={entry} className="m-0 grid min-w-0 gap-1 border-0 p-0">
            <legend className="wrap-anywhere p-0 text-meta">{t('which', { q: entry })}</legend>
            <ul className="-m-1 flex max-h-48 list-none flex-wrap gap-2 overflow-auto p-1">
              {users.map((user) => (
                <li key={user.id}>
                  <Button
                    size="small"
                    onClick={() => {
                      onAdd([user]);
                      setText(entries.filter((other) => other !== entry).join('\n'));
                      // 押したボタンは消える
                      root.current?.focus();
                    }}
                  >
                    <span className="wrap-anywhere min-w-0">
                      {authorName(user)}{' '}
                      <span className="font-normal text-muted">
                        @{user.handle} {user.affiliation}
                      </span>
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          </fieldset>
        ))}
    </div>
  );
}
