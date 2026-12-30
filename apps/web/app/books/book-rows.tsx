'use client';

import { NOTE_TITLE_MAX_LENGTH } from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import { type DragEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Field, FieldLabel } from '../../components/ui/field';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  GripIcon,
  HeadingIcon,
  XIcon,
} from '../../components/ui/icons';
import { Input } from '../../components/ui/input';
import { type BookRow, type BookRowNote, moved } from '../../lib/books';
import { useNoteWords } from '../../lib/use-note-words';
import { SelectionLink } from '../note-finder';
import { OutdatedMark } from '../outdated-mark';
import { badge, hint, noteMeta } from '../styles';

/** 並びを変えたあとに、フォーカスを置くボタン */
type Control = 'up' | 'down' | 'remove';

/**
 * 本の編集画面の、ノートと見出しの並び。矢印のボタンで 1 つずつ、つまみのドラッグで離れた所へ動かし、× で外す。
 * 見出しは動かしても、下のノートを連れていかない。動かしたこと・外したことは onChange の message で知らせる。
 * onAddHeading は、index の行の上に見出しを足す。見出しが上限まであれば、そのわけを書いた要素の ID を headingsFullId に渡す
 */
export function BookRows({
  rows,
  titleOf,
  onChange,
  onAddHeading,
  headingsFullId,
}: {
  rows: readonly BookRow[];
  titleOf: (row: BookRow) => string;
  onChange: (rows: BookRow[], message: string) => void;
  onAddHeading: (index: number) => void;
  headingsFullId: string | undefined;
}) {
  const t = useTranslations('BookForm');
  let position = 0;
  const list = useRef<HTMLOListElement>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  /** 離すと入る所。この行の上（行の数と同じなら最後） */
  const [gap, setGap] = useState<number | null>(null);
  const focusNext = useRef<{ index: number; control: Control } | null>(null);

  // 下へ動かした行は作り直されるように DOM を移り、外した行は消えるので、どちらもフォーカスが落ちる
  useLayoutEffect(() => {
    const target = focusNext.current;
    focusNext.current = null;
    if (target === null) return;
    const row = list.current?.children[Math.min(target.index, rows.length - 1)];
    row?.querySelector<HTMLElement>(`[data-control=${target.control}]`)?.focus();
  }, [rows]);

  // 操作前にボタンで選んだ位置を読み上げる。見出しは章に数えない。
  function announcedTitle(row: BookRow, action: 'move' | 'remove') {
    if (row.kind !== 'note' || row.note !== null) return titleOf(row);
    const before = rows.slice(0, rows.indexOf(row)).filter((item) => item.kind === 'note').length;
    return t(action === 'move' ? 'unreadableBeforeMove' : 'unreadableAt', { position: before + 1 });
  }

  function move(from: number, to: number) {
    const row = rows[from];
    if (row === undefined || to < 0 || to >= rows.length || to === from) return;
    const next = moved(rows, from, to);
    const above = next[to - 1];
    const title = announcedTitle(row, 'move');
    const message =
      above === undefined
        ? t('movedFirst', { title })
        : t('movedBelow', { title, above: announcedTitle(above, 'move') });
    onChange(next, message);
  }
  function step(index: number, by: 1 | -1) {
    focusNext.current = { index: index + by, control: by === 1 ? 'down' : 'up' };
    move(index, index + by);
  }
  function remove(index: number, row: BookRow) {
    focusNext.current = { index, control: 'remove' };
    const message = row.kind === 'heading' ? 'headingRemoved' : 'removed';
    onChange(rows.toSpliced(index, 1), t(message, { title: announcedTitle(row, 'remove') }));
  }
  function dragOver(event: DragEvent<HTMLElement>, index: number) {
    if (dragged === null) return;
    event.preventDefault();
    const { top, height } = event.currentTarget.getBoundingClientRect();
    setGap(event.clientY < top + height / 2 ? index : index + 1);
  }
  function drop(event: DragEvent) {
    if (dragged === null || gap === null) return;
    event.preventDefault();
    // 自分を抜いた分、後ろへ動かすときは 1 つ詰まる
    move(dragged, gap > dragged ? gap - 1 : gap);
  }
  function endDrag() {
    setDragged(null);
    setGap(null);
  }

  return (
    <ol ref={list} className="m-0 list-none border-b border-b-border p-0">
      {rows.map((row, index) => {
        if (row.kind === 'note') position++;
        const label = titleOf(row);
        // 同じ「読めないノート」が並んでも、操作する行を区別できるようにする。見出しは数えない。
        const title =
          row.kind === 'note' && row.note === null ? t('unreadableAt', { position }) : label;
        const isLast = index === rows.length - 1;
        /** 離すと入る所を示す線。最後に入るときだけ、最後の行の下に出す */
        const line = gap === index ? 'top-0' : isLast && gap === rows.length ? 'bottom-0' : null;
        return (
          <li
            key={row.id}
            className={`relative flex flex-wrap items-center justify-end gap-x-2 gap-y-1 border-t border-t-border py-2 ${dragged === index ? 'opacity-60' : ''}`}
            onDragOver={(event) => dragOver(event, index)}
            onDrop={drop}
          >
            {line !== null && (
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute inset-x-0 border-t-2 border-t-accent ${line}`}
              />
            )}
            {/* ドラッグはマウスのためのもの。キーボードと指では矢印のボタンで動かす */}
            <span
              aria-hidden="true"
              title={t('drag')}
              draggable
              className="cursor-grab text-muted pointer-coarse:hidden"
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', title);
                const whole = event.currentTarget.closest('li');
                if (whole) event.dataTransfer.setDragImage(whole, 0, 0);
                setDragged(index);
              }}
              onDragEnd={endDrag}
            >
              <GripIcon />
            </span>
            {row.kind === 'heading' ? (
              <HeadingField
                row={row}
                isEmpty={rows[index + 1]?.kind !== 'note'}
                onChange={(title) => onChange(rows.with(index, { ...row, title }), '')}
              />
            ) : (
              <NoteCell note={row.note} title={label} position={position} />
            )}
            <div className="flex gap-1">
              {row.kind === 'note' && (
                <Button
                  size="icon"
                  aria-label={t('headingAddAbove', { title })}
                  title={t('headingAddAbove', { title })}
                  aria-describedby={headingsFullId}
                  disabled={headingsFullId !== undefined}
                  onClick={() => onAddHeading(index)}
                >
                  <HeadingIcon />
                </Button>
              )}
              <Button
                size="icon"
                data-control="up"
                aria-label={t('up', { title })}
                disabled={index === 0}
                onClick={() => step(index, -1)}
              >
                <ArrowUpIcon />
              </Button>
              <Button
                size="icon"
                data-control="down"
                aria-label={t('down', { title })}
                disabled={isLast}
                onClick={() => step(index, 1)}
              >
                <ArrowDownIcon />
              </Button>
              <Button
                size="icon"
                data-control="remove"
                aria-label={t(row.kind === 'heading' ? 'headingRemove' : 'remove', { title })}
                onClick={() => remove(index, row)}
              >
                <XIcon />
              </Button>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** ノートの行の、番号と題 */
function NoteCell({
  note,
  title,
  position,
}: {
  note: BookRowNote | null;
  title: string;
  position: number;
}) {
  const t = useTranslations('BookForm');
  const words = useNoteWords();
  return (
    <>
      <span aria-hidden="true" className="min-w-6 text-right font-bold text-muted tabular-nums">
        {position}
      </span>
      <div className="min-w-32 flex-1">
        <p className="m-0 wrap-anywhere font-semibold">
          {note === null ? title : <SelectionLink note={note} title={title} />}
        </p>
        {note === null ? (
          <p className={`${hint} m-0`}>{t('unreadableGuide')}</p>
        ) : (
          <div className={noteMeta}>
            <span>{words.authorName(note.author)}</span>
            {note.visibility !== 'public' && (
              <span className={badge}>{words.t(note.visibility)}</span>
            )}
            <OutdatedMark status={note.status} />
          </div>
        )}
      </div>
    </>
  );
}

/** 見出しの行の、名前を書く欄。isEmpty は、すぐ下にノートがなく、読む人の目次に出ないこと */
function HeadingField({
  row,
  isEmpty,
  onChange,
}: {
  row: Extract<BookRow, { kind: 'heading' }>;
  isEmpty: boolean;
  onChange: (title: string) => void;
}) {
  const t = useTranslations('BookForm');
  const emptyId = useId();
  return (
    <div className="min-w-32 flex-1">
      <Field>
        <FieldLabel>{t('heading')}</FieldLabel>
        <Input
          data-heading={row.id}
          value={row.title}
          onChange={(event) => onChange(event.target.value)}
          // Enter を押しても、本の保存にしない
          onKeyDown={(event) => event.key === 'Enter' && event.preventDefault()}
          required
          maxLength={NOTE_TITLE_MAX_LENGTH}
          aria-describedby={isEmpty ? emptyId : undefined}
          className="box-border w-full min-w-0 font-semibold"
        />
      </Field>
      {isEmpty && (
        <p id={emptyId} className={`${hint} m-0 mt-1`}>
          {t('headingEmpty')}
        </p>
      )}
    </div>
  );
}
