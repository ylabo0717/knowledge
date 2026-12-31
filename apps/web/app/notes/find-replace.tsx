'use client';

import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  replaceNext,
} from '@codemirror/search';
import type { Extension } from '@codemirror/state';
import { type Command, runScopeHandlers } from '@codemirror/view';
import { EditorView } from 'codemirror';
import { useTranslations } from 'next-intl';
import {
  type ComponentProps,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../../components/ui/button';
import { Checkbox } from '../../components/ui/checkbox';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ReplaceAllIcon,
  ReplaceIcon,
  SearchIcon,
  XIcon,
} from '../../components/ui/icons';
import { Input } from '../../components/ui/input';
import { useShortcutHint } from '../../components/ui/shortcuts';
import type { Words } from '../../i18n/words';
import {
  type FindHost,
  type FindStatus,
  findReplace,
  findStatus,
  openFind,
  replaceAllMatches,
  replacementPlan,
  SEARCH_INPUT,
  setReplacement,
  typeSearch,
} from '../../lib/find-replace';
import { inConversion } from '../../lib/ime';

/**
 * 書く画面の本文の検索と置換。探して置き換える処理は lib/find-replace.ts。
 * extension を本文のエディターに、button を本文の上に残る行（data-body-bar）に、panel をどこかに置く。
 * コメントの欄では使わない（読んでいるページの、ブラウザーの検索を奪わないため）。area は本文のエディターを包む要素
 */
export function useFindReplace(area: RefObject<HTMLElement | null>): {
  extension: Extension;
  button: ReactNode;
  panel: ReactNode;
} {
  const t = useTranslations('BodyEditor');
  const [host, setHost] = useState<FindHost | null>(null);
  const [extension] = useState(() => findReplace(setHost, t));
  const button = useRef<HTMLButtonElement>(null);
  const shortcut = useShortcutHint('mod+f');
  const open = () => {
    const view = area.current && EditorView.findFromDOM(area.current);
    if (view) openFind(view);
  };
  return {
    extension,
    button: (
      <Button
        ref={button}
        size="small"
        className="max-sm:pr-2.5"
        // キーの書き方は機器で違い、サーバーでは分からない
        title={
          shortcut.text === ''
            ? undefined
            : t('formatHint', { label: t('find.open'), shortcut: shortcut.text })
        }
        aria-keyshortcuts={shortcut.ariaKeyshortcuts}
        onClick={open}
      >
        <SearchIcon />
        {/* 狭い画面では、本文の上の行を 1 段に収めるため、名前を読み上げだけにする */}
        <span className="max-sm:sr-only">{t('find.open')}</span>
      </Button>
    ),
    panel: host && createPortal(<FindPanel host={host} button={button} />, host.dom),
  };
}

function statusText(status: FindStatus, t: Words<'BodyEditor'>): string {
  switch (status.kind) {
    case 'empty':
      return '';
    case 'none':
      return t('find.none');
    case 'replaced':
      return t('find.replaced', { count: status.count });
    case 'found': {
      const { current, total } = status;
      const more = status.more ? 'yes' : 'no';
      return current === null
        ? t('find.total', { total, more })
        : t('find.position', { current, total, more });
    }
  }
}

/** 検索の欄。本文の欄の上端に置き、本文を送っても、上に残る行（button を置いた行）のすぐ下に残す */
function FindPanel({
  host: { view, dom, subscribe },
  button,
}: {
  host: FindHost;
  button: RefObject<HTMLElement | null>;
}) {
  const t = useTranslations('BodyEditor');
  const state = useSyncExternalStore(subscribe, () => view.state);
  const query = getSearchQuery(state);
  const status = findStatus(state);
  const [plan, setPlan] = useState<ReturnType<typeof replacementPlan> | null>(null);
  const [replacing, setReplacing] = useState(false);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);

  // 開いたら言葉の欄に入る。続けて打った文字が本文に入らないよう、描いてすぐ移す
  useLayoutEffect(() => {
    searchInput.current?.focus({ preventScroll: true });
    searchInput.current?.select();
  }, []);

  useLayoutEffect(() => {
    const above = button.current?.closest<HTMLElement>('[data-body-bar]');
    const panels = dom.parentElement;
    if (!above || panels === null) return;
    // 上に残る行は、画面の幅と文字の大きさで高さが変わる
    const observer = new ResizeObserver(() => {
      const top = Number.parseFloat(getComputedStyle(above).top) + above.offsetHeight;
      panels.style.top = `${top}px`;
    });
    observer.observe(above);
    return () => observer.disconnect();
  }, [dom, button]);

  /** 検索する文字が空のまま検索の部品を呼ぶと、欄を開く操作になるので、何もしない */
  const run = (command: Command) => () => {
    if (query.valid) command(view);
  };
  const move = { previous: run(findPrevious), next: run(findNext) };
  const replace = run(replaceNext);

  return (
    <search
      aria-label={t('find.label')}
      className="flex max-h-[65dvh] flex-wrap items-center gap-1.5 overflow-auto p-2"
      onKeyDown={(event) => {
        if (inConversion(event.nativeEvent)) return;
        // Ctrl+F と Esc（lib/find-replace.ts のキー）
        if (runScopeHandlers(view, event.nativeEvent, 'search-panel')) event.preventDefault();
      }}
    >
      <FindField
        ref={searchInput}
        {...{ [SEARCH_INPUT]: '' }}
        label={t('find.search')}
        value={query.search}
        onValueChange={(value) => typeSearch(view, value)}
        onEnter={(shift) => (shift ? move.previous() : move.next())}
      />
      {/* 狭い画面では、件数と「置換欄を開く」を 2 段目に送る */}
      <p role="status" className="m-0 whitespace-nowrap text-meta text-muted max-sm:order-1">
        {statusText(status, t)}
      </p>
      <Button
        size="icon"
        aria-label={t('find.previous')}
        title={t('formatHint', { label: t('find.previous'), shortcut: 'Shift+Enter' })}
        onClick={move.previous}
      >
        <ArrowUpIcon />
      </Button>
      <Button
        size="icon"
        aria-label={t('find.next')}
        title={t('formatHint', { label: t('find.next'), shortcut: 'Enter' })}
        onClick={move.next}
      >
        <ArrowDownIcon />
      </Button>
      <div className="max-sm:order-1">
        <Button
          size="small"
          onClick={() => {
            setPlan(null);
            setReplacing(!replacing);
          }}
        >
          <ReplaceIcon />
          {replacing ? t('find.hideReplace') : t('find.showReplace')}
        </Button>
      </div>
      <Button
        size="icon"
        aria-label={t('find.close')}
        title={t('formatHint', { label: t('find.close'), shortcut: 'Esc' })}
        onClick={() => closeSearchPanel(view)}
      >
        <XIcon />
      </Button>
      {replacing && (
        <div className="flex basis-full flex-wrap items-center gap-1.5 max-sm:order-2">
          <FindField
            label={t('find.replaceWith')}
            className="max-sm:basis-full"
            value={query.replace}
            onValueChange={(value) => setReplacement(view, value)}
            onEnter={replace}
          />
          <Button size="small" disabled={state.readOnly} onClick={replace}>
            <ReplaceIcon />
            {t('find.replace')}
          </Button>
          <Button
            size="small"
            ref={reviewButton}
            disabled={
              state.readOnly ||
              (status.kind !== 'found' && !(status.kind === 'replaced' && status.remaining))
            }
            onClick={() => {
              if (query.valid) setPlan(replacementPlan(state));
            }}
          >
            <ReplaceAllIcon />
            {t('find.replaceAll')}
          </Button>
          {plan && plan.doc === state.doc && plan.query === query && !state.readOnly && (
            <ReplacementPreview
              view={view}
              plan={plan}
              close={() => {
                setPlan(null);
                reviewButton.current?.focus();
              }}
            />
          )}
        </div>
      )}
    </search>
  );
}

const PAGE_SIZE = 20;
function ReplacementPreview({
  view,
  plan,
  close,
}: {
  view: EditorView;
  plan: ReturnType<typeof replacementPlan>;
  close: () => void;
}) {
  const t = useTranslations('BodyEditor');
  const [page, setPage] = useState(0);
  const [excluded, setExcluded] = useState(() => new Set<number>());
  const { doc, query, matches } = plan;
  const start = page * PAGE_SIZE;
  const count = matches.length - excluded.size;
  const selectExact = () => {
    const others = matches.filter(({ from, to }) => doc.sliceString(from, to) !== query.search);
    setExcluded(new Set(others.map(({ from }) => from)));
  };
  return (
    <div className="basis-full min-w-0 space-y-1">
      <div className="flex flex-wrap gap-1">
        <Button size="small" onClick={selectExact}>
          {t('find.exact')}
        </Button>
        <Button size="small" onClick={() => setExcluded(new Set())}>
          {t('find.all')}
        </Button>
      </div>
      <div key={page} className="max-h-[25dvh] overflow-auto">
        {matches.slice(start, start + PAGE_SIZE).map(({ from, to }) => {
          const line = doc.lineAt(from);
          return (
            <Checkbox
              key={from}
              checked={!excluded.has(from)}
              onCheckedChange={(checked) => {
                const next = new Set(excluded);
                if (checked) next.delete(from);
                else next.add(from);
                setExcluded(next);
              }}
            >
              <span className="whitespace-pre-wrap break-all">
                {t('find.line', { number: line.number })}{' '}
                {doc.sliceString(Math.max(line.from, from - 28), from)}
                <del>{doc.sliceString(from, to)}</del>
                <ins className="font-semibold">{query.replace}</ins>
                {doc.sliceString(to, Math.min(line.to, to + 28))}
              </span>
            </Checkbox>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-1">
        {matches.length > PAGE_SIZE && (
          <>
            <Button size="small" disabled={page === 0} onClick={() => setPage(page - 1)}>
              {t('find.back')}
            </Button>
            <Button
              size="small"
              disabled={start + PAGE_SIZE >= matches.length}
              onClick={() => setPage(page + 1)}
            >
              {t('find.forward')}
            </Button>
          </>
        )}
        <Button
          size="small"
          disabled={!count}
          onClick={() => {
            replaceAllMatches(view, plan, excluded);
            close();
          }}
        >
          {t('find.apply', { count })}
        </Button>
        <Button size="small" onClick={close}>
          {t('find.cancel')}
        </Button>
      </div>
    </div>
  );
}

/** 検索する文字か置換後の文字の欄。日本語の変換中の文字は欄にだけ出し、確定してから onValueChange に渡す */
function FindField({
  label,
  value,
  onValueChange,
  onEnter,
  className = '',
  ...props
}: {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  onEnter: (shift: boolean) => void;
} & Pick<ComponentProps<typeof Input>, 'ref' | 'className'>) {
  const [converting, setConverting] = useState<string | null>(null);
  return (
    <Input
      {...props}
      aria-label={label}
      placeholder={label}
      autoComplete="off"
      className={`min-w-32 flex-1 ${className}`}
      value={converting ?? value}
      onChange={(event) => {
        const typed = event.target.value;
        if ('isComposing' in event.nativeEvent && event.nativeEvent.isComposing) {
          setConverting(typed);
        } else onValueChange(typed);
      }}
      onCompositionEnd={(event) => {
        setConverting(null);
        onValueChange(event.currentTarget.value);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || inConversion(event.nativeEvent)) return;
        event.preventDefault();
        const input = event.currentTarget;
        const { selectionStart, selectionEnd } = input;
        onEnter(event.shiftKey);
        // 検索の部品は巡るたびに欄をすべて選ぶ。続けて打ち足せるよう、カーソルを戻す
        input.setSelectionRange(selectionStart, selectionEnd);
      }}
    />
  );
}
