// @vitest-environment jsdom
import { renderNote } from '@knowledge/markdown';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../../i18n/testing';
import { fillBodyWords } from '../../../lib/body-words';
import { tocItems } from '../../../lib/toc';
import { SectionLinkLanding } from './section-link-landing';

vi.mock('next/navigation', () => ({ useRouter: () => ({ bfcacheId: 1 }) }));
vi.mock('../../../lib/api', () => ({ browserApi: {} }));
vi.mock('./note-toc', () => ({ openToc: vi.fn(), selectHeading: vi.fn() }));

it('改訂後の同名見出しを、目次・読み上げ・移動先で同じ順に区別し、旧版とも比較できる', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const { html, headings } = await renderNote(
    '## 判定\n追加分\n\n## 判定\n初回は12点\n\n## 判定\n再検査は8点',
  );
  const names = ['判定 (1/3)', '判定 (2/3)', '判定 (3/3)'];
  const article = document.createElement('article');
  article.className = 'note-body';
  article.setAttribute('data-heading-links', '');
  article.innerHTML = fillBodyWords(html, wordsIn('BodyWords', 'ja'), 'ja');
  document.body.append(article);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <WithMessages>
          <SectionLinkLanding
            id="note"
            revision={2}
            headings={headings}
            author="u"
            link={{ revision: 1, heading: '判定-1' }}
            hasToc
          />
        </WithMessages>,
      ),
    );
    expect(host.textContent).toContain('同じ節とは限りません');
    expect(host.querySelector('a[href="/notes/note/revisions/1?view=full"]')).not.toBeNull();
    expect([...host.querySelectorAll('a[href^="#"]')].map((a) => a.textContent)).toEqual(
      names.map((name) => expect.stringContaining(name)),
    );
    expect(host.querySelector('a[href="#判定-2"]')?.textContent).toContain('再検査は8点');
    expect(tocItems(headings).map((item) => item.text)).toEqual(names);
    expect(
      [...article.querySelectorAll('.heading-anchor')].map((a) => a.getAttribute('aria-label')),
    ).toEqual(names.map((name) => `「${name}」へのリンク`));
  } finally {
    await act(async () => root.unmount());
    article.remove();
    host.remove();
    vi.unstubAllGlobals();
  }
});
