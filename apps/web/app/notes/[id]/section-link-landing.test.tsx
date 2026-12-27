// @vitest-environment jsdom
import { renderNote } from '@knowledge/markdown';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../../i18n/testing';
import { fillBodyWords } from '../../../lib/body-words';
import { READING_KEY, recordRead } from '../../../lib/reading-marks';
import { tocItems } from '../../../lib/toc';
import { ReadingResume } from './reading-resume';
import { SectionLinkLanding } from './section-link-landing';

vi.mock('next/navigation', () => ({ useRouter: () => ({ bfcacheId: 1 }) }));
vi.mock('../../../lib/api', () => ({ browserApi: {} }));
vi.mock('../../../lib/visible-time', () => ({ afterVisibleFor: () => () => {} }));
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
    const now = Date.UTC(2026, 11, 27);
    vi.useFakeTimers({ toFake: ['Date'], now });
    recordRead(localStorage, 'u', { noteId: 'note', revision: 1, heading: '判定-1' }, now);
    await act(async () =>
      root.render(
        <WithMessages>
          <ReadingResume
            id="note"
            revision={2}
            headings={headings}
            userId="u"
            linked={false}
            hasToc
          />
        </WithMessages>,
      ),
    );
    expect([...host.querySelectorAll('button')].map((b) => b.textContent)).toEqual(
      names.map((name) => expect.stringContaining(name)),
    );
    expect(host.textContent).toContain('再検査は8点');
  } finally {
    vi.useRealTimers();
    localStorage.removeItem(READING_KEY);
    await act(async () => root.unmount());
    article.remove();
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('節の冒頭には図のエラー、カード、コピーのボタン、脚注を含めない', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const { html, headings } = await renderNote(
    '## 判定\n~~~\n実行\n~~~\n\n本文[^1]\n\n## 判定\n\n[^1]: 脚注の中身',
  );
  const article = document.createElement('article');
  article.className = 'note-body';
  article.setAttribute('data-heading-links', '');
  article.innerHTML = fillBodyWords(html, wordsIn('BodyWords', 'ja'), 'ja');
  const [first, second] = article.querySelectorAll('h2');
  first?.insertAdjacentHTML('afterend', '<p class="mermaid-error">図のエラー</p>');
  second?.insertAdjacentHTML('afterend', '<p class="note-card-slot">カードの題</p>');
  document.body.append(article);
  const host = document.createElement('div');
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
            link={{ revision: 1, heading: '判定' }}
            hasToc
          />
        </WithMessages>,
      ),
    );
    expect(host.textContent).toContain('実行');
    expect(host.textContent).not.toContain('図のエラー');
    expect(host.textContent).not.toContain('カードの題');
    expect(host.textContent).not.toContain('コピー');
    expect(host.textContent).not.toContain('脚注');
  } finally {
    await act(async () => root.unmount());
    article.remove();
    vi.unstubAllGlobals();
  }
});
