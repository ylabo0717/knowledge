'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { type Backlink, browserApi } from '../../../lib/api';
import { BACKLINKS_ID } from '../../../lib/note-sections';
import { sectionLinkPath } from '../../../lib/section-link';
import { NoteItem } from '../../note-item';
import { authorLink, noteList } from '../../styles';
import { SectionRetry, useSection } from './section';

/**
 * 読む画面の「このノートへのリンク」。このノートへリンクしている読めるノートを並べ、なければ何も出さない。
 * 各ノートには、リンクを書いた公開中の版で、どの節のどの文からリンクしているか（まわり）を添え、節の見出しからその節へ移れる。
 * まわりを作る前に公開したままのノートは、ノートだけを出す。
 * initial はページを描いたときに取れた一覧で、取れなければ null。そのときは読み込めなかったことと「再読み込み」を出す。
 * 開いたまま読み直して取れなかったときは、前の一覧（0 件でも）と一緒に出す
 */
export function Backlinks({ noteId, initial }: { noteId: string; initial: Backlink[] | null }) {
  const t = useTranslations('Backlinks');
  const {
    data: notes,
    failed,
    pending,
    reload,
  } = useSection(initial, async () => (await browserApi.notes.backlinks({ id: noteId })).notes);
  if (notes?.length === 0 && !failed) return null;
  return (
    <section aria-labelledby={BACKLINKS_ID}>
      <h2 id={BACKLINKS_ID}>{t('title')}</h2>
      {(notes === null || failed) && (
        <SectionRetry pending={pending} onRetry={reload}>
          {t('failed')}
        </SectionRetry>
      )}
      {notes !== null && notes.length > 0 && (
        <ul className={noteList}>
          {notes.map((linking) => (
            <NoteItem key={linking.id} note={linking}>
              <LinkContext backlink={linking} />
            </NoteItem>
          ))}
        </ul>
      )}
    </section>
  );
}

/** リンク元のどこでリンクしているか。節の見出し（その版のその節へのリンク）と、リンクを含む文 */
function LinkContext({ backlink: { id, revision, context } }: { backlink: Backlink }) {
  const t = useTranslations('Backlinks');
  if (context === null || (context.heading === null && context.sentence === '')) return null;
  const { heading, sentence } = context;
  return (
    <div className="mt-2 grid gap-0.5 border-l-2 border-border pl-3 text-meta">
      {heading && (
        <Link
          href={sectionLinkPath(id, { revision, heading: heading.anchor })}
          className={`${authorLink} w-fit`}
        >
          {heading.text}
          <span className="sr-only">{t('openSection')}</span>
        </Link>
      )}
      {sentence && <p className="m-0 wrap-anywhere text-fg">{sentence}</p>}
    </div>
  );
}

/**
 * コメントの見出しの行の右に置く、このノートへのリンクの欄へ移るリンク。コメントが長くても、参照元の一覧へすぐ移れる。
 * リンクがない（0 件）か、取れなかったときは何も出さない（空の枠を置かない）
 */
export function BacklinksJump({ initial }: { initial: Backlink[] | null }) {
  const t = useTranslations('Backlinks');
  if (initial === null || initial.length === 0) return null;
  return (
    <a href={`#${BACKLINKS_ID}`} className="text-meta">
      {t('jump', { initial: initial.length })}
    </a>
  );
}
