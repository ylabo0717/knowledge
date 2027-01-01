'use client';

import { useTranslations } from 'next-intl';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { HelpTip } from '../../../components/ui/tooltip';
import { browserApi } from '../../../lib/api';
import { createTaskMarks, type TaskMarksState, taskKeys } from '../../../lib/task-marks';

/** 変換した本文の、まだ済んでいない項目のチェックボックス（packages/markdown） */
const OPEN_BOX = '<input type="checkbox" disabled';

interface Item {
  box: HTMLInputElement;
  key: string;
  text: string;
  /** 書いた人が済みにした項目。そのまま見せ、変えさせない */
  done: boolean;
}

/** 本文のチェックリストの項目を、上から順に集める */
function itemsIn(body: HTMLElement): Item[] {
  const found = [...body.querySelectorAll('li.task-list-item')].flatMap((li) => {
    const box = li.querySelector<HTMLInputElement>(
      ':scope > input[type="checkbox"], :scope > p:first-child > input[type="checkbox"]',
    );
    if (!box?.parentElement) return [];
    // 下の項目や、読む人によって出方が変わるボタン（「概要」）とカードは、項目の文に数えない
    const own = box.parentElement.cloneNode(true) as Element;
    for (const other of own.querySelectorAll('ul, ol, button, div, pre, table, blockquote'))
      other.remove();
    return [{ box, text: (own.textContent ?? '').replace(/\s+/g, ' ').trim() }];
  });
  const keys = taskKeys(found.map((item) => item.text));
  return found.map((item, i) => ({
    ...item,
    key: keys[i] ?? '',
    done: item.box.hasAttribute('checked'),
  }));
}

/**
 * 読む人が、ほかの人のノートのチェックリストに自分だけのチェックを付ける欄（lib/task-marks.ts）。
 * チェックボックスは変換した本文のものをそのまま使い、読めてから押せるようにする。本文の上に、付けた数を出す。
 * 印は開くたびに読むので、ほかの端末で付けたものも出る。まだ済んでいない項目がなければ何も出さない
 */
export function TaskMarks({
  id,
  body,
  html,
}: {
  id: string;
  body: RefObject<HTMLElement | null>;
  /** body に出している本文。変わったら項目を集め直す */
  html: string;
}) {
  const t = useTranslations('TaskMarks');
  const total = html.split(OPEN_BOX).length - 1;
  const [state, setState] = useState<TaskMarksState>({ keys: null, failed: null });
  const [items, setItems] = useState<Item[]>([]);
  const marks = useRef<ReturnType<typeof createTaskMarks>>(null);

  useEffect(() => {
    if (total === 0) return;
    marks.current ??= createTaskMarks(
      {
        read: () => browserApi.notes.taskMarks({ id }),
        change: (change) => browserApi.notes.changeTaskMarks({ id, ...change }),
      },
      setState,
    );
    void marks.current.load();
  }, [id, total]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: html は項目を集め直すきっかけで、副作用の中では DOM を読む
  useEffect(() => {
    const el = body.current;
    if (el === null || total === 0) return;
    const found = itemsIn(el);
    setItems(found);
    const onChange = (event: Event) => {
      const item = found.find(({ box }) => box === event.target);
      if (item) marks.current?.set([item.key], item.box.checked);
    };
    el.addEventListener('change', onChange);
    return () => el.removeEventListener('change', onChange);
  }, [body, html, total]);

  const { keys, failed } = state;
  useEffect(() => {
    for (const [i, { box, text, key, done }] of items.entries()) {
      if (done) continue;
      box.setAttribute('aria-label', text || t('item', { number: i + 1 }));
      // 名前は本文の文なので、言語も本文と同じにする
      box.removeAttribute('lang');
      box.disabled = keys === null;
      box.checked = keys?.has(key) ?? false;
    }
  }, [items, keys, t]);

  if (total === 0) return null;
  const known = new Set(items.map(({ key }) => key));
  const dropped = items.length === 0 ? [] : [...(keys ?? [])].filter((key) => !known.has(key));
  return (
    <div className="mb-4 text-meta print:hidden">
      <p className="m-0 flex items-center gap-1 text-muted">
        {t('title')}
        {keys !== null && (
          <span className="font-bold text-fg tabular-nums">
            {t('count', { done: items.filter((i) => !i.done && keys.has(i.key)).length, total })}
          </span>
        )}
        <HelpTip label={t('title')}>{t('help')}</HelpTip>
      </p>
      {failed !== null && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-danger">
          {t(failed === 'load' ? 'loadFailed' : 'saveFailed')}
          {failed === 'load' && (
            <Button size="small" onClick={() => void marks.current?.load()}>
              {t('retry')}
            </Button>
          )}
        </div>
      )}
      {dropped.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {t('dropped', { count: dropped.length })}
          <Button size="small" onClick={() => marks.current?.set(dropped, false)}>
            {t('close')}
          </Button>
        </div>
      )}
    </div>
  );
}
