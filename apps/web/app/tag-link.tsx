import Link from 'next/link';
import { TagIcon } from '../components/ui/tag-icon';
import { tagPath } from '../lib/note-display';
import { tagChip } from './styles';

/** タグの札。名前の左にアイコンを付け、押すとそのタグのノートの一覧（href を渡せばそこ）に移る */
export function TagLink({ tag, href = tagPath(tag) }: { tag: string; href?: string }) {
  return (
    <Link href={href} className={tagChip}>
      <TagIcon tag={tag} />
      <span className="wrap-anywhere min-w-0">{tag}</span>
    </Link>
  );
}
