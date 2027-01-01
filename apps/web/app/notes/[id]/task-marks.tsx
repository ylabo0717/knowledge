'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { HelpTip } from '../../../components/ui/tooltip';
import { browserApi } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { readBodyText } from '../../../lib/body-quote';
import { BODY_ID } from '../../../lib/note-sections';
import {
  createTaskMarks,
  openTaskCount,
  type TaskMarksState,
  taskKeys,
} from '../../../lib/task-marks';
import { Failure } from '../../failure-message';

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
    // 下の項目と、項目に添えたコードや表は、項目の文に数えない
    const own = box.parentElement.cloneNode(true) as Element;
    for (const other of own.querySelectorAll('ul, ol, pre, table, blockquote')) other.remove();
    return [{ box, text: readBodyText(own).text.replace(/\s+/g, ' ').trim() }];
  });
  const keys = taskKeys(found.map((item) => item.text));
  return found.map((item, i) => ({
    ...item,
    key: keys[i] ?? '',
    done: item.box.hasAttribute('checked'),
  }));
}

/**
 * 読む人が、ほかの人のノートのチェックリストに自分だけのチェックを付ける欄（lib/task-marks.ts）。本文の上に置き、付けた数を出す。
 * チェックボックスは変換した本文のものをそのまま使い、印を読めてから押せるようにする。
 * 印は開くたびに読むので、ほかの端末で付けたものも出る
 */
export function TaskMarks({
  id,
  html,
}: {
  id: string;
  /** 下に出している本文。変わったら項目を集め直す */
  html: string;
}) {
  const t = useTranslations('TaskMarks');
  const errorMessage = useApiErrorMessage();
  const [{ keys, failed }, setState] = useState<TaskMarksState>({ keys: null, failed: null });
  const [items, setItems] = useState<Item[]>([]);
  const [marks] = useState(() =>
    createTaskMarks(
      {
        read: () => browserApi.notes.taskMarks({ id }),
        change: (change) => browserApi.notes.changeTaskMarks({ id, ...change }),
      },
      setState,
    ),
  );

  useEffect(() => void marks.load(), [marks]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: html は項目を集め直すきっかけで、副作用の中では DOM を読む
  useEffect(() => {
    const body = document.getElementById(BODY_ID);
    if (body === null) return;
    const found = itemsIn(body);
    for (const [i, { box, text, done }] of found.entries()) {
      if (done) continue;
      box.setAttribute('aria-label', text || t('item', { number: i + 1 }));
      // 名前は本文の文なので、言語も本文と同じにする
      if (text) box.removeAttribute('lang');
    }
    setItems(found);
    const onChange = (event: Event) => {
      const item = found.find(({ box }) => box === event.target);
      if (item) marks.set([item.key], item.box.checked);
    };
    body.addEventListener('change', onChange);
    return () => body.removeEventListener('change', onChange);
  }, [html, marks, t]);

  useEffect(() => {
    for (const { box, key, done } of items) {
      if (done) continue;
      box.disabled = keys === null;
      box.checked = keys?.has(key) ?? false;
    }
  }, [items, keys]);

  const known = new Set(items.map(({ key }) => key));
  const dropped = items.length === 0 ? [] : [...(keys ?? [])].filter((key) => !known.has(key));
  return (
    <div className="mb-4 text-meta print:hidden">
      <p className="m-0 flex items-center gap-1 text-muted">
        {t('title')}
        {keys !== null && (
          <span className="font-bold text-fg tabular-nums">
            {t('count', {
              done: items.filter((item) => !item.done && keys.has(item.key)).length,
              total: openTaskCount(html),
            })}
          </span>
        )}
        <HelpTip label={t('title')}>{t('help')}</HelpTip>
      </p>
      {failed !== null && (
        <div className="flex flex-wrap items-center gap-2">
          <Failure className="m-0">
            {errorMessage(failed.error, t(failed.at === 'load' ? 'loadFailed' : 'saveFailed'))}
          </Failure>
          {failed.at === 'load' && (
            <Button size="small" onClick={() => void marks.load()}>
              {t('retry')}
            </Button>
          )}
        </div>
      )}
      {dropped.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {t('dropped', { count: dropped.length })}
          <Button size="small" onClick={() => marks.set(dropped, false)}>
            {t('close')}
          </Button>
        </div>
      )}
    </div>
  );
}
