import { useTranslations } from 'next-intl';
import type { LogoName } from '../../components/ui/tag-icon';
import { textLink } from '../styles';

type Credit = {
  /** 製品ではない線画は null にして、名前を文言から引く */
  name: string | null;
  author: string;
  source: string;
  /** 権利者が付けた利用の許諾 */
  license?: { name: string; url: string };
};

/** ロゴの出典。ロゴを足して出典を忘れると、型の検査で落ちる */
const LOGO_CREDITS: Record<LogoName, Credit> = {
  typescript: {
    name: 'TypeScript',
    author: 'Microsoft',
    source: 'https://www.typescriptlang.org/branding',
  },
  rust: {
    name: 'Rust',
    author: 'Rust Foundation',
    source: 'https://rustfoundation.org/policy/rust-trademark-policy',
    license: { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' },
  },
  git: {
    name: 'Git',
    author: 'Jason Long',
    source: 'https://git-scm.com/community/logos',
    license: { name: 'CC BY 3.0', url: 'https://creativecommons.org/licenses/by/3.0/' },
  },
  php: {
    name: 'PHP',
    author: 'Colin Viebrock',
    source: 'https://www.php.net/download-logos',
    license: { name: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/' },
  },
  cpp: {
    name: 'C++',
    author: 'Standard C++ Foundation',
    source: 'https://isocpp.org/home/terms-of-use',
  },
  html: {
    name: 'HTML5',
    author: 'W3C',
    source: 'https://www.w3.org/html/logo/',
    license: { name: 'CC BY 3.0', url: 'https://creativecommons.org/licenses/by/3.0/' },
  },
  css: {
    name: 'CSS',
    author: 'CSS-Next Community Group',
    source: 'https://github.com/CSS-Next/logo.css',
    license: { name: 'CC0 1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
  },
  javascript: {
    name: 'JavaScript',
    author: 'Christopher Williams',
    source: 'https://github.com/voodootikigod/logo.js',
    license: { name: 'MIT', url: 'https://github.com/voodootikigod/logo.js/blob/master/LICENSE' },
  },
  ruby: {
    name: 'Ruby',
    author: 'Yukihiro Matsumoto',
    source: 'https://www.ruby-lang.org/en/about/logo/',
    license: { name: 'CC BY-SA 2.5', url: 'https://creativecommons.org/licenses/by-sa/2.5/' },
  },
  webassembly: {
    name: 'WebAssembly',
    author: 'Carlos Baraza',
    source: 'https://github.com/carlosbaraza/web-assembly-logo',
    license: { name: 'CC0 1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
  },
  markdown: {
    name: 'Markdown',
    author: 'Dustin Curtis',
    source: 'https://github.com/dcurtis/markdown-mark',
    license: { name: 'CC0 1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
  },
  bash: {
    name: 'Bash',
    author: 'Free Software Foundation',
    source: 'https://github.com/odb/official-bash-logo',
    license: { name: 'Free Art License 1.3', url: 'https://artlibre.org/licence/lal/en/' },
  },
  linux: {
    name: 'Linux',
    author: 'Larry Ewing, Garrett LeSage, IFo Hancroft',
    source: 'https://github.com/torvalds/linux/blob/master/Documentation/images/COPYING-logo',
  },
  debian: {
    name: 'Debian',
    author: 'Software in the Public Interest, Inc.',
    source: 'https://www.debian.org/logos/',
    license: { name: 'CC BY-SA 3.0', url: 'https://creativecommons.org/licenses/by-sa/3.0/' },
  },
  jenkins: {
    name: 'Jenkins',
    author: 'Jenkins project',
    source: 'https://www.jenkins.io/artwork/',
    license: { name: 'CC BY-SA 3.0', url: 'https://creativecommons.org/licenses/by-sa/3.0/' },
  },
  opencv: {
    name: 'OpenCV',
    author: 'OpenCV',
    source: 'https://opencv.org/media-kit/',
  },
  godot: {
    name: 'Godot',
    author: 'Andrea Calabró',
    source: 'https://godotengine.org/press/',
    license: { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' },
  },
};

const CREDITS: Credit[] = [
  ...Object.values(LOGO_CREDITS),
  {
    name: null,
    author: 'Lucide',
    source: 'https://lucide.dev',
    license: { name: 'ISC, MIT', url: 'https://lucide.dev/license' },
  },
];

/** タグのアイコンの出典。CC のロゴは作者とライセンスの表示が要るので、だれでも開けるタグの一覧の下に畳んで置く */
export function IconCredits() {
  const t = useTranslations('IconCredits');
  return (
    <details className="mt-8 text-meta text-muted">
      <summary className="cursor-pointer">{t('title')}</summary>
      <ul className="mt-2 mb-1 pl-5">
        {CREDITS.map(({ name, author, source, license }) => (
          <li key={source}>
            <a href={source} className={textLink}>
              {name ?? t('lineIcons')}
            </a>
            : {author}
            {license &&
              t.rich('license', {
                name: license.name,
                a: (text) => (
                  <a href={license.url} className={textLink}>
                    {text}
                  </a>
                ),
              })}
          </li>
        ))}
      </ul>
      <p className="m-0">{t('trademarks')}</p>
    </details>
  );
}
