'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '../../components/ui/button';
import { FocusGrid, FocusGridItem } from '../../components/ui/focus-grid';
import { RefreshIcon, SmileIcon, XIcon } from '../../components/ui/icons';
import { Input } from '../../components/ui/input';
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '../../components/ui/popover';
import { Tabs, TabsList, TabsPanel, TabsTab } from '../../components/ui/tabs';
import {
  type EmojiEntry,
  emojiWrittenIn,
  loadEmoji,
  loadWrittenEmoji,
  searchEmoji,
  type WrittenEmoji,
} from '../../lib/emoji-table';
import { inConversion } from '../../lib/ime';
import {
  emojiIn,
  NOTE_EMOJI_CATEGORIES,
  type NoteEmojiCategory,
  type NoteEmojiOption,
} from '../../lib/note-emoji';
import { Failure } from '../failure-message';

/** 検索の結果に並べる数。1 文字だけ打つと何百も当たる */
const SEARCH_LIMIT = 100;

/** 絵文字の表。読み終えていれば中身（entries は一覧に並べて言葉で探すもの、written は打ち込めば選べるもの） */
type Table = { entries: EmojiEntry[]; written: WrittenEmoji } | 'unread' | 'loading' | 'failed';

/**
 * 絵文字を選ぶ欄（書く画面と、本を作る・編集する欄）。題の左の丸いボタンにいま選んでいる絵文字（選んでいなければ薄い顔の印）を出し、
 * 押すと絵文字を選ぶ面を開く。選ぶか「外す」を押すと閉じてボタンに戻る。
 * 絵文字の表は大きいので、初めて開いたときに読む。読めなければ、開き直すか「再試行」で読み直す
 */
export function EmojiPicker({
  emoji,
  disabled,
  onChange,
}: {
  emoji: string | null;
  disabled?: boolean;
  onChange: (emoji: string | null) => void;
}) {
  const t = useTranslations('EmojiPicker');
  const locale = useLocale();
  const [table, setTable] = useState<Table>('unread');

  async function read() {
    if (table !== 'unread' && table !== 'failed') return;
    setTable('loading');
    setTable(
      await Promise.all([loadEmoji(locale), loadWrittenEmoji(locale)])
        .then(([entries, written]) => ({ entries, written }))
        .catch(() => 'failed' as const),
    );
  }

  return (
    <Popover onOpenChange={(open) => open && read()}>
      <PopoverTrigger size="icon" aria-label={t('open')} disabled={disabled}>
        {emoji === null ? (
          <SmileIcon className="text-muted" />
        ) : (
          <span className="text-lead">{emoji}</span>
        )}
      </PopoverTrigger>
      {/* 題の左に置くので、ボタンの左の端にそろえて開く */}
      <PopoverContent align="start" sideOffset={6}>
        <PopoverTitle>{t('title')}</PopoverTitle>
        <EmojiChoices emoji={emoji} table={table} onChoose={onChange} onRetry={read} />
        <div>
          <PopoverClose size="small" disabled={emoji === null} onClick={() => onChange(null)}>
            <XIcon />
            {t('clear')}
          </PopoverClose>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * 絵文字を探す欄、分類の切り替え、絵文字の並び。何か打つと分類の代わりに検索の結果（絵文字を打てばその絵文字）を並べ、分類を押すと打った文字を消して戻る。
 * 閉じると消えるので、開き直すと「おすすめ」から始まる
 */
function EmojiChoices({
  emoji,
  table,
  onChoose,
  onRetry,
}: {
  emoji: string | null;
  table: Table;
  onChoose: (emoji: string) => void;
  onRetry: () => void;
}) {
  const t = useTranslations('EmojiPicker');
  const [category, setCategory] = useState<NoteEmojiCategory>('recommended');
  const [text, setText] = useState('');
  const query = text.trim();
  const searching = query !== '';
  const read = typeof table === 'string' ? null : table;
  /** 並べる絵文字。表が要るのに、まだなければ null */
  function choicesToShow(): NoteEmojiOption[] | null {
    if (!searching) return emojiIn(category, read?.entries ?? null);
    if (read === null) return null;
    // 絵文字そのものを打つか貼り付けたら、一覧に並べないもの（国旗、肌の色を変えたものなど）でも選べる
    const written = emojiWrittenIn(read.written, query).slice(0, SEARCH_LIMIT);
    return written.length > 0 ? written : searchEmoji(read.entries, query, SEARCH_LIMIT);
  }
  const options = choicesToShow();

  /** 読み上げる知らせ。分類を並べている間はない */
  function message() {
    if (options === null) return table === 'failed' ? null : t('loading');
    if (!searching) return null;
    if (options.length === 0) return t('none');
    return t(options.length === SEARCH_LIMIT ? 'foundMany' : 'found', { count: options.length });
  }

  const choices =
    options !== null ? (
      <EmojiGrid emoji={emoji} options={options} onChoose={onChoose} />
    ) : (
      table === 'failed' && (
        <div className="grid justify-items-start gap-2">
          <Failure className="m-0 text-meta">{t('failed')}</Failure>
          {/* 押すと消えるが、フォーカスは面の部品（Popover）が面の中に戻す */}
          <Button size="small" onClick={onRetry}>
            <RefreshIcon />
            {t('retry')}
          </Button>
        </div>
      )
    );
  // 並びの高さを決めて、分類や結果の数で面の大きさが変わらないようにする。次の段を半分見せて、続きがあると分かる高さにする。
  // フォーカスの線が切れないよう、周りに余白を取る
  const area = '-m-1 h-44 overflow-y-auto p-1';
  return (
    <>
      <Input
        type="search"
        className="box-border w-full min-w-0"
        aria-label={t('search')}
        placeholder={t('searchHint')}
        value={text}
        onValueChange={setText}
        onKeyDown={(event) => {
          // 本の欄（form）の中で使うので、Enter で本を保存しない
          if (event.key === 'Enter' && !inConversion(event.nativeEvent)) event.preventDefault();
        }}
      />
      <Tabs
        className="grid grid-cols-[minmax(0,1fr)] gap-2"
        value={searching ? null : category}
        onValueChange={(next) => {
          if (next === null) return;
          setCategory(next);
          setText('');
        }}
      >
        <TabsList aria-label={t('categories')}>
          {NOTE_EMOJI_CATEGORIES.map(({ name, icon }) => (
            <TabsTab
              key={name}
              value={name}
              iconOnly
              aria-label={t(`category.${name}`)}
              title={t(`category.${name}`)}
            >
              {/* 画面を操作するエージェントは、ボタンを中の文字で探す。並びにある同じ絵文字のボタンと紛れないよう、名前に数えさせない */}
              <span aria-hidden="true">{icon}</span>
            </TabsTab>
          ))}
        </TabsList>
        <p role="status" className="m-0 text-meta text-muted">
          {/* 分類の名前は切り替えが読み上げるので、重ねて読ませない */}
          {message() ?? (
            <span aria-hidden="true">{searching ? t('results') : t(`category.${category}`)}</span>
          )}
        </p>
        {/* key を分けて、切り替えるか言葉を打ち直したら並びの先頭から見せる */}
        {searching ? (
          <section key={`results-${query}`} aria-label={t('results')} className={area}>
            {choices}
          </section>
        ) : (
          <TabsPanel key={category} value={category} className={area}>
            {choices}
          </TabsPanel>
        )}
      </Tabs>
    </>
  );
}

/** 絵文字の並び。emoji はいま選んでいる絵文字 */
function EmojiGrid({
  emoji,
  options,
  onChoose,
}: {
  emoji: string | null;
  options: NoteEmojiOption[];
  onChoose: (emoji: string) => void;
}) {
  return (
    <FocusGrid className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(2.25rem,1fr))] gap-1 p-0">
      {options.map(({ emoji: option, label }) => (
        <li key={option}>
          <FocusGridItem
            value={option}
            aria-label={label}
            title={label}
            aria-pressed={option === emoji}
            onClick={() => onChoose(option)}
            // いま選んでいる絵文字だけ枠を付けて示す
            render={<PopoverClose tone={option === emoji ? 'default' : 'ghost'} size="icon" />}
          >
            <span className="text-lead">{option}</span>
          </FocusGridItem>
        </li>
      ))}
    </FocusGrid>
  );
}
