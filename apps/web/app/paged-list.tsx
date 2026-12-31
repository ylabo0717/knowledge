import { useTranslations } from 'next-intl';
import type { ComponentProps, ReactNode } from 'react';
import { ArrowRightIcon } from '../components/ui/icons';
import type { ListPage, ListWords } from '../lib/list-page';
import { ListRetry } from './list-retry';
import { ListLink, ListStart } from './list-start';
import { ReturnableList } from './returnable-list';
import { actionLink, hint, pager, textLink } from './styles';

/**
 * 一覧を読み込めなかったときの案内と「もう一度読み込む」。URL の位置が壊れていると API は 400 を返し、読み直しても同じに失敗するので、
 * 続きから読んでいたら（continued）先頭へのリンクも出す
 */
export function ListFailed({
  label,
  continued,
  firstPath,
}: {
  label: string;
  continued: boolean;
  firstPath: string;
}) {
  const t = useTranslations('PagedList');
  return (
    <ListRetry>
      {continued
        ? t.rich('failedFromStart', {
            label,
            a: (text) => (
              <ListLink href={firstPath} className={textLink}>
                {text}
              </ListLink>
            ),
          })
        : t('failed', { label })}
    </ListRetry>
  );
}

/** 一覧の下の「次へ」と、続きのページから先頭のページへ戻るリンク。next は続きのパス（なければ null）。どちらもなければ何も出さない */
export function Pager({
  more,
  next,
  continued,
  firstPath,
}: {
  more: string;
  next: string | null;
  continued: boolean;
  firstPath: string;
}) {
  const t = useTranslations('PagedList');
  if (next === null && !continued) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4">
      {next !== null && (
        <ListLink href={next} className={pager}>
          <span>{more}</span>
          <ArrowRightIcon />
        </ListLink>
      )}
      {continued && (
        <ListLink href={firstPath} className={`${actionLink} mt-3`}>
          {t('toStart')}
        </ListLink>
      )}
    </div>
  );
}

/**
 * 続きの位置で読む一覧の 1 ページ（lib/list-page.ts）。ページの種類ごとに、並べるもの・0 件のページの案内・終わりの案内・
 * 一覧ごとの空の状態（none）・読み込めなかったときの再試行のどれか 1 つと、続きがあれば一覧に合わせた名前の続きへのリンクを出す。
 * 続きは押したときだけ読み、自動では読み込まない。0 件のページと終わりの案内は、読み上げにも伝わるよう状態のメッセージにする
 */
export function PagedList<T>(props: {
  page: ListPage<T>;
  words: ListWords;
  /** 一覧の先頭のページのパス（終わりから戻る・壊れた位置から読み直す） */
  firstPath: string;
  /** cursor の位置から出す、同じ一覧のパス */
  nextPath: (cursor: string) => string;
  /** 先頭のページが 0 件で続きもないときに出す、一覧ごとの空の状態 */
  none: ReactNode;
  /** 並べるものの行（NoteItem・NotificationRow） */
  children: (items: readonly T[]) => ReactNode;
}) {
  const { page, words, firstPath } = props;
  // ページごとに違う値。取り直して続きの位置だけが変わったときは、フォーカスを移す操作がないので動かない
  const at = JSON.stringify([
    firstPath,
    'continued' in page && page.continued,
    'nextCursor' in page && page.nextCursor,
    page.kind,
  ]);
  return (
    <ListStart at={at} label={words.label}>
      <PagedContent {...props} />
    </ListStart>
  );
}

function PagedContent<T>({
  page,
  words,
  firstPath,
  nextPath,
  none,
  children,
}: ComponentProps<typeof PagedList<T>>) {
  const t = useTranslations('PagedList');
  switch (page.kind) {
    case 'failed':
      return <ListFailed label={words.label} continued={page.continued} firstPath={firstPath} />;
    case 'none':
      return none;
    case 'end':
      return (
        <p role="status" className={hint}>
          {words.end}{' '}
          <ListLink href={firstPath} className={textLink}>
            {t('toStart')}
          </ListLink>
        </p>
      );
    case 'emptyPage':
      return (
        <>
          <p role="status" className={hint}>
            {t('emptyPage', { more: words.more })}
          </p>
          <Pager
            more={words.more}
            next={nextPath(page.nextCursor)}
            continued={page.continued}
            firstPath={firstPath}
          />
        </>
      );
    case 'items':
      return (
        <>
          <ReturnableList>{children(page.items)}</ReturnableList>
          <Pager
            more={words.more}
            next={page.nextCursor === null ? null : nextPath(page.nextCursor)}
            continued={page.continued}
            firstPath={firstPath}
          />
        </>
      );
  }
}
