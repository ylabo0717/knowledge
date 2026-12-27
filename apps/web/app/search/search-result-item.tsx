import type { SearchMatch } from '@knowledge/contract';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { SearchResult } from '../../lib/api';
import { coverageText, markedHighlights } from '../../lib/search-display';
import { useSearchWords } from '../../lib/use-search-words';
import { Highlighted } from '../highlighted';
import { NoteItem } from '../note-item';
import { textLink } from '../styles';
import { MatchedSectionLink } from './matched-section-link';

/**
 * 検索の結果の 1 件（カード）。抜粋（語が節に散ったら節ごとの抜粋、添付ファイルで一致したら添付ファイルごとの名前と抜粋）、語がそろったところ、
 * 一致したところを含む節へのリンクを添える。おすすめで意味だけで見つけた結果は、意味が近い節（添付ファイルにあればそのファイル）の書き出しを抜粋にし、「意味が近い」と書いて
 * 語の印は付けない（markedHighlights）。節へのリンクは API が返した見出し（heading）があるときだけ、そのアンカーで作る。
 * highlights は題と抜粋で印を付ける、語ごとの正規表現（検索の応答の highlights）。q・match・back は節へのリンクが
 * 読む画面に残す、探した言葉と戻り先の検索のページ
 */
export function SearchResultItem({
  result,
  highlights,
  bookmarked,
  q,
  match,
  back,
  rank,
}: {
  result: SearchResult;
  highlights: readonly string[];
  bookmarked: boolean | undefined;
  q: string;
  match: SearchMatch;
  back: string;
  /** 先頭のページで上から何番目か（続きのページなら null）。関連候補は検索の結果ではないので渡さない */
  rank?: number | null;
}) {
  const t = useTranslations('Search');
  const tSearch = useSearchWords();
  const marked = markedHighlights(result, highlights);
  return (
    <NoteItem
      note={result}
      bookmarked={bookmarked}
      highlight={marked}
      dateLabel={t('updated')}
      rank={rank}
    >
      {result.attachments ? (
        <>
          {result.attachments.length > 1 && (
            <p className="mt-1 mb-0 text-meta">
              {t('matchingFiles', { count: result.attachments.length })}
            </p>
          )}
          <ul className="mt-1 mb-0 grid list-none gap-1 p-0">
            {result.attachments.map((attachment) => (
              <li key={attachment.id} className="wrap-anywhere text-meta text-muted">
                {t('attachment')}{' '}
                <Link
                  href={`/attachments/${encodeURIComponent(attachment.id)}`}
                  className={textLink}
                >
                  {attachment.filename}
                </Link>
                {attachment.excerpt && (
                  <>
                    : <Highlighted text={attachment.excerpt} patterns={marked} />
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      ) : result.matchedIn === 'sections' && result.excerpts ? (
        // 語が別々の節に散ったので、1 つの節へは案内せず、節ごとの抜粋を並べる
        <ul className="mt-1 mb-0 grid list-none gap-1 p-0">
          {result.excerpts.map((excerpt) => (
            <li key={excerpt} className="wrap-anywhere text-meta text-muted">
              <Highlighted text={excerpt} patterns={marked} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 mb-0 wrap-anywhere text-meta text-muted">
          <Highlighted text={result.excerpt} patterns={marked} />
        </p>
      )}
      {/* 語がどこでそろったか。抜粋の一致が本文の画面に出る 1 つの節でなければ、そう添える（節へのリンクは API が添えない） */}
      <p className="mt-1 mb-0 text-meta text-muted">
        {t('matched', { result: coverageText(result, highlights.length, tSearch) })}
      </p>
      {/* 題は記事の先頭へ、こちらは一致したところを含む節へ。抜粋と並べて独立したリンクにする */}
      {result.heading && (
        <p className="mt-1 mb-0 w-fit wrap-anywhere text-meta">
          <MatchedSectionLink
            origin={{
              id: result.id,
              revision: result.revision,
              heading: result.heading.anchor,
              q,
              match,
              back,
            }}
            text={result.heading.text}
          />
        </p>
      )}
    </NoteItem>
  );
}
