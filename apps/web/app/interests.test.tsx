import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WithMessages } from '../i18n/testing';
import { Interests } from './interests';

const introduction = {
  affiliation: '',
  bio: '',
  interests: ['ベクトル検索'],
  interestsUpdatedAt: '2026-12-01T00:00:00.000Z',
};

describe('最近の興味', () => {
  it('人のページでは見出しにし、読む画面の「書いた人」では記事の見出しに混ぜない', () => {
    const heading = renderToStaticMarkup(
      <WithMessages>
        <Interests introduction={introduction} titleAs="h2" />
      </WithMessages>,
    );
    expect(heading).toMatch(/<h2[^>]*>最近の興味（2026年12月）<\/h2>/);
    const inNote = renderToStaticMarkup(
      <WithMessages>
        <Interests introduction={introduction} titleAs="p" />
      </WithMessages>,
    );
    expect(inNote).toContain('最近の興味（2026年12月）');
    expect(inNote).not.toContain('<h2');
  });
});
