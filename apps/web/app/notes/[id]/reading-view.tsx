'use client';

import { useTranslations } from 'next-intl';
import {
  createContext,
  type ReactNode,
  use,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Button } from '../../../components/ui/button';
import { SlidersIcon, UndoIcon, XIcon } from '../../../components/ui/icons';
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from '../../../components/ui/popover';
import { Radio, RadioGroup } from '../../../components/ui/radio';
import { anchorShift, type ReadingAnchor, readingAnchor } from '../../../lib/reading-position';
import {
  defaultReadingSettings,
  parseReadingSettings,
  READING_COOKIE,
  type ReadingKey,
  type ReadingSettings,
  readingChoices,
  readingCookie,
  readingCookieValue,
  readingKeys,
} from '../../../lib/reading-settings';
import { readingLine } from '../../../lib/toc';

/**
 * 表示を残す Cookie を読み書きする。同じページの表示の調整（記事の上と目次の下）と本文が、同じ値を見る。
 * 画面の中で戻ったときは、サーバーが前に描いた古い値ではなく、いまの Cookie の値で出す
 */
const listeners = new Set<() => void>();
const readingStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  read(): string {
    const prefix = `${READING_COOKIE}=`;
    return (
      document.cookie
        .split('; ')
        .find((item) => item.startsWith(prefix))
        ?.slice(prefix.length) ?? ''
    );
  },
  write(settings: ReadingSettings) {
    // biome-ignore lint/suspicious/noDocumentCookie: 同期で書いてすぐ組み直すため。非同期の Cookie Store API では、書き終わる前に組み直して読む位置を戻せない
    document.cookie = readingCookie(settings, location.protocol === 'https:');
    for (const listener of listeners) listener();
  },
};

/** 選んだ表示。initial はサーバーが描いたときの Cookie の値で、読み込み直後（hydration）はこれを使う */
function useReadingSettings(initial: string): ReadingSettings {
  const value = useSyncExternalStore(readingStore.subscribe, readingStore.read, () => initial);
  return useMemo(() => parseReadingSettings(value), [value]);
}

const ReadingContext = createContext<{
  initial: string;
  change: (next: ReadingSettings) => void;
} | null>(null);

/** 表示を変える前に覚えた、読む位置の線にあった本文の要素 */
interface Kept {
  element: Element;
  anchor: ReadingAnchor;
  line: number;
}

/**
 * 読む画面の記事。読む人が選んだ本文の表示（文字の大きさ・行間・本文の幅）を data-reading-* に出し、globals.css がそれで本文を組む。
 * initial はサーバーが読んだ Cookie の値で、初めの描画から選んだ表示で出す（読み込んだあとに本文が組み直らない）。
 * 表示を変えたら、読む位置の線（目次がいま読んでいる見出しを決める線）にあった所を同じ高さに戻すので、いま読んでいる節は変わらない。
 * フォーカスは動かさない（選んだラジオボタンに残る）
 */
export function ReadingView({ initial, children }: { initial: string; children: ReactNode }) {
  const settings = useReadingSettings(initial);
  const article = useRef<HTMLElement>(null);
  const kept = useRef<Kept | null>(null);

  // 組み直したあと、描く前に戻す（ずれた位置を見せない）
  // biome-ignore lint/correctness/useExhaustiveDependencies: settings は戻すきっかけで、中では DOM を測る
  useLayoutEffect(() => {
    const place = kept.current;
    kept.current = null;
    if (place === null || !place.element.isConnected) return;
    window.scrollBy(
      0,
      anchorShift(place.element.getBoundingClientRect(), place.anchor, place.line),
    );
  }, [settings]);

  const change = (next: ReadingSettings) => {
    if (readingCookieValue(next) === readingCookieValue(settings)) return;
    kept.current = keepReadingPlace(article.current);
    readingStore.write(next);
  };

  return (
    <ReadingContext value={{ initial, change }}>
      <article
        ref={article}
        data-reading-size={settings.size}
        data-reading-leading={settings.leading}
        data-reading-width={settings.width}
      >
        {children}
      </article>
    </ReadingContext>
  );
}

/** 読む位置の線にある本文の要素を覚える。線が本文より上なら、本文を組み直しても見えている所は動かないので null */
function keepReadingPlace(article: HTMLElement | null): Kept | null {
  const body = article?.querySelector('.note-body[data-heading-links]');
  if (!body) return null;
  // 目次と同じ線（上に残るヘッダーの下から、見えている所の上から 3 分の 1）
  const top = Math.max(
    0,
    document.querySelector('body > header')?.getBoundingClientRect().bottom ?? 0,
  );
  const line = readingLine(top, window.innerHeight);
  const elements = [...body.children];
  const anchor = readingAnchor(
    elements.map((element) => element.getBoundingClientRect()),
    line,
  );
  const element = anchor && elements[anchor.index];
  return anchor && element ? { element, anchor, line } : null;
}

/**
 * 本文の表示を調整するボタンと、押すと開く面。選ぶとその場で本文に効き、この端末のブラウザーに残る（Cookie）。
 * ページは止めないので、変えた本文を見ながら選べる。Esc か外を押すと閉じて、ボタンにフォーカスを戻す
 */
export function ReadingSettingsButton({ align = 'end' }: { align?: 'start' | 'end' }) {
  const t = useTranslations('ReadingSettings');
  const context = use(ReadingContext);
  // biome-ignore lint/plugin: 開発者に向けた文で、画面には出ない
  if (context === null) throw new Error('ReadingSettingsButton は ReadingView の中に置く');
  const settings = useReadingSettings(context.initial);
  const [reset, setReset] = useState(false);
  const choose = (next: ReadingSettings) => {
    setReset(false);
    context.change(next);
  };
  return (
    <Popover>
      <PopoverTrigger size="small">
        <SlidersIcon />
        {t('open')}
      </PopoverTrigger>
      {/* 記事の上ではボタンの右の端にそろえて開き（end）、左から始まる本文を隠しすぎないようにする */}
      <PopoverContent align={align} sideOffset={6}>
        <PopoverTitle>{t('title')}</PopoverTitle>
        <PopoverDescription>{t('guide')}</PopoverDescription>
        {readingKeys.map((key) => (
          <ChoiceGroup
            key={key}
            name={key}
            value={settings[key]}
            onChange={(value) => choose({ ...settings, [key]: value })}
          />
        ))}
        <p className="m-0 text-meta text-muted">{t('widthGuide')}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="small"
            onClick={() => {
              choose(defaultReadingSettings);
              setReset(true);
            }}
          >
            <UndoIcon />
            {t('reset')}
          </Button>
          <PopoverClose size="small">
            <XIcon />
            {t('close')}
          </PopoverClose>
          <span role="status" className="text-meta text-muted">
            {reset && t('resetDone')}
          </span>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** 1 つの項目（文字の大きさなど）のラジオボタンの組。見出し（legend）の下に選択肢を横に並べ、狭ければ折り返す */
function ChoiceGroup<K extends ReadingKey>({
  name,
  value,
  onChange,
}: {
  name: K;
  value: ReadingSettings[K];
  onChange: (value: ReadingSettings[K]) => void;
}) {
  const t = useTranslations('ReadingSettings');
  const legendId = useId();
  const options: readonly ReadingSettings[ReadingKey][] = readingChoices[name];
  return (
    <fieldset className="m-0 grid gap-1 border-none p-0">
      <legend id={legendId} className="p-0 text-meta font-semibold">
        {t(`label.${name as ReadingKey}`)}
      </legend>
      <RadioGroup
        aria-labelledby={legendId}
        className="flex flex-wrap gap-x-3 gap-y-1"
        value={value}
        onValueChange={(next) => next !== null && onChange(next as ReadingSettings[K])}
      >
        {options.map((option) => (
          <Radio key={option} value={option} className="flex items-center gap-1">
            {t(`option.${option}`)}
          </Radio>
        ))}
      </RadioGroup>
    </fieldset>
  );
}
