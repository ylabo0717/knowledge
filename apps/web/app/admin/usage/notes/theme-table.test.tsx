import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WithMessages } from '../../../../i18n/testing';
import { ThemeTable } from './theme-table';

it('推移の折れ線は、値を画面の言語の区切りでつないで読み上げる', () => {
  const theme = {
    tag: 'デプロイ',
    reads: 10,
    trend: [3, 5, 2],
    change: null,
    notes: 1,
    writers: 1,
    perNote: 10,
    averageSeconds: null,
  };
  const html = (locale: 'ja' | 'en') =>
    renderToStaticMarkup(
      <WithMessages locale={locale}>
        <ThemeTable label="テーマ" themes={[theme]} cut={false} />
      </WithMessages>,
    );
  expect(html('ja')).toContain('aria-label="3、5、2"');
  expect(html('en')).toContain('aria-label="3, 5, 2"');
});
