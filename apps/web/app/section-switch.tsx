import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { BookOpenIcon, NotebookIcon } from '../components/ui/icons';

const sections = [
  ['notes', '/', NotebookIcon],
  ['books', '/books', BookOpenIcon],
] as const;

/**
 * トップ（公開されたノート）と本の一覧の一番上に、同じ場所で出す、ノートと本の切り替え。
 * 公開された本に、メニューを開かなくても気づけるようにする。トップに本のカードを並べると一部の本に閲覧が偏り、
 * 一覧の切り替え（すべての更新など）に「本」を足すとノートの絞り込みと種類の違うものが混ざるので、別の段に置く。
 * 2 段の役割を見分けられるように、下の一覧の切り替えは塗った札、こちらは下線のタブにする
 */
export function SectionSwitch({ section }: { section: (typeof sections)[number][0] }) {
  const t = useTranslations('SectionSwitch');
  return (
    <nav aria-label={t('label')} className="mb-4 border-b border-b-border">
      <ul className="m-0 flex list-none flex-wrap gap-x-2 p-0">
        {sections.map(([name, href, Icon]) => (
          <li key={name}>
            <Link
              href={href}
              aria-current={name === section ? 'page' : undefined}
              className="-mb-px flex items-center gap-2 border-b-2 border-b-transparent px-3 py-2 font-bold text-lead text-muted no-underline transition-colors hover:text-fg hover:no-underline aria-[current=page]:border-b-accent aria-[current=page]:text-fg forced-colors:aria-[current=page]:contrast-selected"
            >
              <Icon />
              {t(name)}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
