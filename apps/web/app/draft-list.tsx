import Link from 'next/link';
import type { DraftItem } from '../lib/api';
import { DraftSummary } from './draft-meta';
import { Highlighted } from './highlighted';
import { card, noteList } from './styles';

/** 自分の下書きのカードの一覧（検索の結果と、読む画面の「自分の下書きからのリンク」）。押すと書く画面へ移る。highlights は抜粋で印を付ける正規表現（GET /me/drafts の応答） */
export function DraftList({
  drafts,
  highlights = [],
}: {
  drafts: readonly DraftItem[];
  highlights?: readonly string[];
}) {
  return (
    <ul className={noteList}>
      {drafts.map((draft) => (
        <li
          key={draft.id}
          className={`group relative transition-colors hover:border-accent/50 ${card}`}
        >
          {/* リンクを ::after でカード全体に広げる。フォーカスの枠もカード全体に出す */}
          <Link
            href={`/notes/${encodeURIComponent(draft.id)}/edit`}
            className="block no-underline outline-none after:absolute after:inset-0 after:rounded-card hover:no-underline focus-visible:after:outline-2 focus-visible:after:outline-accent"
          >
            <DraftSummary draft={draft} />
          </Link>
          {draft.excerpt && (
            <p className="mt-1 mb-0 wrap-anywhere text-meta text-muted">
              <Highlighted text={draft.excerpt} patterns={highlights} />
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}
