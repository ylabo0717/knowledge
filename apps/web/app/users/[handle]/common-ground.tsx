import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import type { CommonGroundItem } from '../../../lib/api';
import { useNoteWords } from '../../../lib/use-note-words';
import { hint, textLink } from '../../styles';

/**
 * 人のページの「あなたとの接点」。読む人とその人の、公開ノートでのやり取りと、同じ興味・同じタグを文で並べ、話しかけるきっかけにする。
 * 接点がなければ何も出さない
 */
export function CommonGround({ name, items }: { name: string; items: CommonGroundItem[] }) {
  const t = useTranslations('CommonGround');
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="common-ground">
      <h2 id="common-ground" className={`${hint} m-0 font-normal`}>
        {t('title')}
      </h2>
      <ul className="wrap-anywhere m-0 mt-1 grid list-none gap-1 p-0">
        {items.map((item) => (
          <li
            key={
              item.kind === 'tag' ? `tag ${item.tag}` : `${item.kind} ${'by' in item && item.by}`
            }
          >
            <Sentence name={name} item={item} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function Sentence({ name, item }: { name: string; item: CommonGroundItem }) {
  const t = useTranslations('CommonGround');
  const { displayTitle } = useNoteWords();
  const link = (note: { id: string }) => (text: ReactNode) => (
    <Link href={`/notes/${note.id}`} className={textLink}>
      {text}
    </Link>
  );
  switch (item.kind) {
    case 'comment':
      return t.rich(item.by === 'them' ? 'commentByThem' : 'commentByYou', {
        name,
        title: displayTitle(item.note.title),
        note: link(item.note),
      });
    case 'link':
      return t.rich(item.by === 'them' ? 'linkByThem' : 'linkByYou', {
        name,
        fromTitle: displayTitle(item.from.title),
        from: link(item.from),
        toTitle: displayTitle(item.to.title),
        to: link(item.to),
      });
    case 'interests':
      return t('interests', {
        interests: item.interests
          .map((text) => t('quoted', { text }))
          .reduce((first, second) => t('join', { first, second })),
      });
    case 'tag':
      return t.rich('tag', {
        tag: item.tag,
        mineTitle: displayTitle(item.mine.title),
        mine: link(item.mine),
        theirsTitle: displayTitle(item.theirs.title),
        theirs: link(item.theirs),
      });
  }
}
