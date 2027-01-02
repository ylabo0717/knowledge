'use client';

import { NOTE_TAG_MAX_LENGTH, NOTE_TAGS_MAX, tagKey } from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '../../components/ui/button';
import { PlusIcon, XIcon } from '../../components/ui/icons';
import { Input } from '../../components/ui/input';
import { TagIcon } from '../../components/ui/tag-icon';
import { browserApi } from '../../lib/api';
import {
  addTags,
  endsWithSeparator,
  entersTag,
  pastedTags,
  tagSuggestions,
} from '../../lib/tag-input';
import { hint, tagChip, tagList, touchTarget } from '../styles';

/** 変換中（IME）の入力か。変換を確定するまでは、区切りを打ってもタグにしない */
const composingInput = (event: { nativeEvent: Event }) =>
  'isComposing' in event.nativeEvent && event.nativeEvent.isComposing === true;

/**
 * 書く画面のタグの欄。タグは本文に書かず、ここで題と同じくノートの項目として付ける。
 * 付けたタグはいつも並べ、打つ欄は使わないあいだ「タグ」のボタンに畳む（題も付けずに本文から書き始める人の邪魔をしない）。押すと欄を開いて入る。
 * 打って Enter か読点・カンマで付け、× で外す。「#当番 #鍵」は確定すると 2 個に分ける（全角の ＃ も同じ）。「Issue #36」は 1 個のまま。改行かタブの入った文字を貼り付けると、そこで区切って付ける。
 * 日本語の変換中のキーではタグにせず、読点などで終えて変換を確定したら付ける。
 * 空の欄で Backspace を押すと最後のタグを外す。空の欄の Mod-Enter は使わず、公開の確認を開くキー（note-editor.tsx）に譲る。欄を出ると、打ちかけの文字もタグにし、付けられなかったものがなければ畳む。
 * 何も打っていないあいだは、自分が付けてきたタグ（GET /me/notes/counts。取り方は下と同じ）を下に重ねて並べ、選ぶだけで付けられるようにする（毎週同じタグを付ける人が、打ち直さずに済むように）。
 * 打ったときの候補は、使われているタグ（GET /tags）を欄に入ったときに一度だけ取って出す。届く前に付けたタグは、打ったとおりのまま残す。disabled のあいだは付けも外しもさせない
 */
export function TagInput({
  tags,
  disabled = false,
  onChange,
  onPendingChange,
}: {
  tags: string[];
  disabled?: boolean;
  onChange: (tags: string[]) => void;
  onPendingChange?: (pending: boolean) => void;
}) {
  const t = useTranslations('TagInput');
  const [field, updateField] = useState<{
    text: string;
    notice?: string;
  } | null>(null);
  const open = field !== null;
  function setField(next: typeof field) {
    updateField(next);
    // 入力を残す案内があるときは、フォーカスを外しても確定しない。
    onPendingChange?.(Boolean(next?.text && !next.notice));
  }
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  // 使われているタグの名前。取る前と、取れなかったときは null（次に欄に入ったときに取り直す）
  const [known, setKnown] = useState<string[] | null>(null);
  // 自分のノートに付けたタグの名前（付けた数の多い順）。取り方は known と同じ
  const [own, setOwn] = useState<string[] | null>(null);
  const listId = useId();
  const noticeId = useId();
  const full = tags.length >= NOTE_TAGS_MAX;
  const addedKeys = tags.map(tagKey);
  // 上限まで付いていても、付けられなかった語を直す間は欄が開いている。そこで選ぶと上限を超え、保存が 400 になり続ける
  const suggestions = full ? [] : tagSuggestions(own ?? [], tags);

  function loadNames() {
    if (known === null) {
      setKnown([]);
      browserApi.tags.list({}).then(
        (r) => setKnown(r.tags.map(({ name }) => name)),
        () => setKnown(null),
      );
    }
    if (own === null) {
      setOwn([]);
      browserApi.me.notes.counts().then(
        (r) => setOwn(r.tags.map(({ name }) => name)),
        () => setOwn(null),
      );
    }
  }

  /** 候補のタグを付ける。押した候補は消えるので、フォーカスを打つ欄へ戻す */
  function pick(tag: string) {
    const next = [...tags, tag];
    onChange(next);
    if (next.length >= NOTE_TAGS_MAX) setField(null);
    else input.current?.focus();
  }

  function commit(text: string, leaving = false) {
    const { tags: next, remaining, invalid } = addTags(tags, text, known ?? []);
    const added = next.length - tags.length;
    if (added > 0) onChange(next);
    if (remaining.length > 0) {
      const notice = [
        next.length >= NOTE_TAGS_MAX && t('overflow', { added, count: NOTE_TAGS_MAX }),
        invalid && t('invalid', { length: NOTE_TAG_MAX_LENGTH }),
      ]
        .filter(Boolean)
        .join(' ');
      setField({ text: remaining.join(', '), notice });
    } else {
      setField(leaving || next.length >= NOTE_TAGS_MAX ? null : { text: '' });
    }
  }

  /** index 番目のタグを外す。押した × は消えるので、フォーカスを次の ×（なければ前の ×、「タグ」のボタンか打つ欄）へ移す */
  function remove(index: number) {
    flushSync(() => onChange(tags.filter((_, at) => at !== index)));
    const rest = root.current?.querySelectorAll<HTMLButtonElement>(':scope > ul button') ?? [];
    const next = rest[Math.min(index, rest.length - 1)];
    (next ?? root.current?.querySelector<HTMLElement>('input, button'))?.focus();
  }

  // 「タグ」のボタンで開いた欄に入る
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  return (
    <div ref={root} className="flex flex-wrap items-center gap-1.5">
      {tags.length > 0 && (
        <ul className={`${tagList} m-0`} aria-label={t('added')}>
          {tags.map((tag, index) => (
            <li
              key={tag}
              className="flex items-center gap-1 rounded-full border border-border bg-bg py-0.5 pr-1 pl-2 text-label text-fg"
            >
              <TagIcon tag={tag} />
              <span className="wrap-anywhere min-w-0">{tag}</span>
              <button
                type="button"
                className={`inline-flex cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0.5 text-muted hover:bg-accent-soft hover:text-accent ${touchTarget}`}
                aria-label={t('remove', { tag })}
                disabled={disabled}
                onClick={() => remove(index)}
              >
                <XIcon />
              </button>
            </li>
          ))}
        </ul>
      )}
      {field ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: 欄と候補の外へフォーカスが出たことを、まとめて受けるだけ
        <div
          className="relative flex min-w-40 flex-1 flex-wrap items-center gap-1.5"
          onBlur={(event) => {
            // 欄から候補へ移っただけなら、畳まない
            if (event.currentTarget.contains(event.relatedTarget)) return;
            onPendingChange?.(false);
            if (!field.notice) commit(field.text, true);
          }}
        >
          <Input
            ref={input}
            aria-label={t('label')}
            className="min-w-40 flex-1"
            placeholder={t('placeholder')}
            list={listId}
            aria-describedby={field.notice ? noticeId : undefined}
            disabled={disabled}
            value={field.text}
            onFocus={loadNames}
            onChange={(event) => {
              const value = event.target.value;
              if (!composingInput(event) && endsWithSeparator(value)) commit(value);
              else setField({ text: value });
            }}
            onPaste={(event) => {
              const text = pastedTags(event.currentTarget, event.clipboardData.getData('text'));
              if (text === null) return;
              event.preventDefault();
              commit(text);
            }}
            // 変換中の区切りは、変換を確定したときに付ける（確定のあとに入力のイベントが来ないブラウザーがある）
            onCompositionStart={() => onPendingChange?.(true)}
            onCompositionEnd={(event) => {
              onPendingChange?.(Boolean(event.currentTarget.value && !field.notice));
              if (endsWithSeparator(event.currentTarget.value)) commit(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              const opensPublish = (event.ctrlKey || event.metaKey) && field.text === '';
              if (entersTag(event.nativeEvent) && !opensPublish) {
                event.preventDefault();
                commit(field.text);
              } else if (
                event.key === 'Backspace' &&
                !event.nativeEvent.isComposing &&
                field.text === '' &&
                tags.length > 0
              ) {
                onChange(tags.slice(0, -1));
              }
            }}
          />
          {field.notice && (
            <span id={noticeId} role="status" className={hint}>
              {field.notice}
            </span>
          )}
          {field.text === '' && suggestions.length > 0 && (
            // 下の行に重ねて出す。行を押し下げると、ほかの所を押した瞬間に候補が消えて行が上がり、押した所からずれる。
            // biome-ignore lint/a11y/noNoninteractiveElementInteractions: 欄からフォーカスを奪わないためだけに受ける（奪うと、押し終わる前に候補が消えるブラウザーがある）
            <ul
              className={`${tagList} absolute inset-x-0 top-full z-10 m-0 mt-1 rounded-control border border-border bg-bg p-2 shadow-md`}
              aria-label={t('suggestions')}
              onMouseDown={(event) => event.preventDefault()}
            >
              {suggestions.map((tag) => (
                <li key={tag}>
                  <button
                    type="button"
                    className={`${tagChip} ${touchTarget} cursor-pointer text-left`}
                    aria-label={t('addTag', { tag })}
                    disabled={disabled}
                    // 付けると次の候補が詰まるので、ダブルクリックの 2 回目では付けない
                    onClick={(event) => event.detail < 2 && pick(tag)}
                  >
                    <PlusIcon />
                    <span className="wrap-anywhere min-w-0">{tag}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <datalist id={listId}>
            {known
              ?.filter((name) => !addedKeys.includes(tagKey(name)))
              .map((name) => (
                <option key={name} value={name} />
              ))}
          </datalist>
        </div>
      ) : full ? (
        <span className={hint}>{t('full', { count: NOTE_TAGS_MAX })}</span>
      ) : (
        <Button
          size="small"
          aria-label={t('add')}
          disabled={disabled}
          onClick={() => setField({ text: '' })}
        >
          <PlusIcon />
          {t('open')}
        </Button>
      )}
    </div>
  );
}
