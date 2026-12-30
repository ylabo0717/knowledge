import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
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
export function SectionSwitch({
  section,
  children,
}: {
  section: (typeof sections)[number][0];
  /** 切り替えと同じ段の右に置く操作。段の高さは操作がなくても同じにし、切り替えたときに一覧が動かないようにする。
   * 狭い幅でも 1 行に収まるよう、切り替えの余白とアイコンを減らす（英語の名前は長い） */
  children?: ReactNode;
}) {
  const t = useTranslations('SectionSwitch');
  return (
    <div className="mb-4 flex min-h-13.5 flex-wrap items-center justify-between gap-x-2 border-b border-b-border">
      <nav aria-label={t('label')} className="self-end">
        <ul className="m-0 flex list-none flex-wrap gap-x-2 p-0">
          {sections.map(([name, href, Icon]) => (
            <li key={name}>
              <Link
                href={href}
                aria-current={name === section ? 'page' : undefined}
                className="-mb-px flex items-center gap-2 border-b-2 border-b-transparent px-2 py-2 min-[26rem]:px-3 font-bold text-lead text-muted no-underline transition-colors hover:text-fg hover:no-underline aria-[current=page]:border-b-accent aria-[current=page]:text-fg forced-colors:aria-[current=page]:contrast-selected"
              >
                <Icon className="max-[24rem]:hidden" />
                {t(name)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {children && <div className="my-1">{children}</div>}
    </div>
  );
}
