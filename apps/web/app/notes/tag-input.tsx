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
import { addTags, endsWithSeparator, entersTag, pastedTags } from '../../lib/tag-input';
import { hint, tagList, touchTarget } from '../styles';

/** 変換中（IME）の入力か。変換を確定するまでは、区切りを打ってもタグにしない */
const composingInput = (event: { nativeEvent: Event }) =>
  'isComposing' in event.nativeEvent && event.nativeEvent.isComposing === true;

/**
 * 書く画面のタグの欄。タグは本文に書かず、ここで題と同じくノートの項目として付ける。
 * 付けたタグはいつも並べ、打つ欄は使わないあいだ「タグ」のボタンに畳む（題も付けずに本文から書き始める人の邪魔をしない）。押すと欄を開いて入る。
 * 打って Enter か読点・カンマで付け、× で外す。「#当番 #鍵」は確定すると 2 個に分ける（全角の ＃ も同じ）。「Issue #36」は 1 個のまま。改行かタブの入った文字を貼り付けると、そこで区切って付ける。
 * 日本語の変換中のキーではタグにせず、読点などで終えて変換を確定したら付ける。
 * 空の欄で Backspace を押すと最後のタグを外す。欄を出ると、打ちかけの文字もタグにし、付けられなかったものがなければ畳む。
 * 候補は、使われているタグ（GET /tags）を欄に入ったときに一度だけ取って出す。届く前に付けたタグは、打ったとおりのまま残す。disabled のあいだは付けも外しもさせない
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
  const listId = useId();
  const noticeId = useId();
  const full = tags.length >= NOTE_TAGS_MAX;
  const addedKeys = tags.map(tagKey);

  function loadKnown() {
    if (known !== null) return;
    setKnown([]);
    browserApi.tags.list({}).then(
      (r) => setKnown(r.tags.map(({ name }) => name)),
      () => setKnown(null),
    );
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
    const rest = root.current?.querySelectorAll<HTMLButtonElement>('li button') ?? [];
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
        <>
          <Input
            ref={input}
            aria-label={t('label')}
            className="min-w-40 flex-1"
            placeholder={t('placeholder')}
            list={listId}
            aria-describedby={field.notice ? noticeId : undefined}
            disabled={disabled}
            value={field.text}
            onFocus={loadKnown}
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
              if (entersTag(event.nativeEvent)) {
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
            onBlur={() => {
              onPendingChange?.(false);
              if (!field.notice) commit(field.text, true);
            }}
          />
          {field.notice && (
            <span id={noticeId} role="status" className={hint}>
              {field.notice}
            </span>
          )}
          <datalist id={listId}>
            {known
              ?.filter((name) => !addedKeys.includes(tagKey(name)))
              .map((name) => (
                <option key={name} value={name} />
              ))}
          </datalist>
        </>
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
