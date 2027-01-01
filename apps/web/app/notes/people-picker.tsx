'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { XIcon } from '../../components/ui/icons';
import type { NoteDraft } from '../../lib/api';
import { useNoteWords } from '../../lib/use-note-words';
import { hint, tagList, touchTarget } from '../styles';
import { UserAvatar } from '../user-avatar';
import { ManyReaders } from './many-readers';
import { PersonSearch } from './person-search';

type Person = NoteDraft['readers'][number];

/**
 * 持ち主がノートごとに選ぶ人の一覧と、足す欄。kind は、公開範囲「指定した人だけ」の読める人（公開の確認と、公開範囲のダイアログ）か、
 * 共同編集者。どれも書く画面で使う。
 * 名前かユーザー名を打つと候補（GET /users。自分と無効になった人は出ない）を出し、選ぶと足す。× で外す。
 * 選んだ結果は onChoose に任せ、渡された一覧（people）だけを見せる。読める人は確定するまで画面の中だけの選択で、共同編集者は選ぶと
 * すぐ保存する。AI エージェントには、すぐ保存する共同編集者だけ、選ぶときに人に確かめさせる。
 * 読める人は、まとめて選ぶこともできる（ManyReaders）。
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
  /**
   * 受け付ければ true。ほかの変更を送っていて送れなければ false を返し、選んだ人は busy が終わるまで待たせる。
   * 2 人以上を一度に渡すのは、読める人をまとめて選んだときだけ
   */
  onChoose: (people: Person[], chosen: boolean) => boolean;
}) {
  const t = useTranslations('PeoplePicker');
  const tKind = useTranslations(kind);
  const { authorName } = useNoteWords();
  const root = useRef<HTMLElement>(null);
  const removed = useRef<number | null>(null);
  const waiting = useRef<{ people: Person[]; chosen: boolean }[]>([]);
  /** 選んだ人を渡してから、描き直して people に入るまでの間か。その間に続けて選んだ人は、前の people をもとに足し引きさせずに待たせる */
  const settling = useRef(false);
  const [, wake] = useState(0);
  const isChosen = (handle: string) => people.some((person) => person.handle === handle);

  function choose(person: Person, chosen: boolean) {
    waiting.current.push({ people: [person], chosen });
    if (!busy && !settling.current) sendNext();
  }
  /**
   * まとめて選ぶ。探し終えてから呼ばれ、その間に一覧が変わっていることがあるので、ここでは渡さず、描き直したあとの一覧に
   * 足す（下のエフェクト）
   */
  function chooseMany(found: Person[]) {
    waiting.current.push({ people: found, chosen: true });
    wake((times) => times + 1);
  }
  /** 待たせている選択を 1 つ送る。待つ間に同じ人をもう一度選んでいて、もうそのとおりになっているものは飛ばす */
  function sendNext() {
    for (const { people: picked, chosen } of [...waiting.current]) {
      const needed = picked.filter(({ handle }) => isChosen(handle) !== chosen);
      if (needed.length > 0 && !onChoose(needed, chosen)) return;
      waiting.current.shift();
      if (needed.length === 0) continue;
      settling.current = true;
      if (!chosen) removed.current = people.findIndex(({ handle }) => handle === needed[0]?.handle);
      return;
    }
  }
  useEffect(() => {
    settling.current = false;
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

  return (
    <section data-people-picker ref={root} aria-label={tKind('title')} className="grid gap-2">
      {/* 共同編集者は、すぐ上の見出しか、開いたボタン（「共同編集者: 1 人」）に同じことが出ているので、読み上げにだけ残す */}
      <p className={kind === 'CoEditors' ? 'sr-only' : 'm-0 text-meta text-muted'}>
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
                data-agent-confirm={
                  kind === 'CoEditors' ? t('agentRemove', { name: authorName(person) }) : undefined
                }
                onClick={() => choose(person, false)}
              >
                <XIcon />
              </button>
            </li>
          ))}
        </ul>
      )}
      <PersonSearch
        label={tKind('add')}
        placeholder={t('placeholder')}
        confirmText={kind === 'CoEditors' ? (name) => t('agentAdd', { name }) : undefined}
        isChosen={isChosen}
        onSelect={(user) => choose(user, true)}
      />
      {kind === 'Readers' && <ManyReaders isChosen={isChosen} onAdd={chooseMany} />}
      <p className={`${hint} m-0`}>{tKind('guide')}</p>
    </section>
  );
}
