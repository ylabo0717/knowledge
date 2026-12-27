import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { ContributionGraph } from './contribution-graph';

it('活動の一覧は新しい月から、期間内の0回の日も読み上げ名と同じ表記で出す', () => {
  const html = renderToStaticMarkup(
    <WithMessages>
      <ContributionGraph
        graph={{
          total: 1,
          weeks: [
            {
              month: null,
              days: [
                { day: '2026-11-29', count: null },
                { day: '2026-11-30', count: 1, label: '11/30: 1 回', level: 1 },
                { day: '2026-12-01', count: 0, label: '12/1: 0 回', level: 0 },
              ],
            },
          ],
        }}
      />
    </WithMessages>,
  );
  expect(html.slice(html.indexOf('<details'))).toMatch(
    /2026年12月.*12\/1: 0 回.*2026年11月.*11\/30: 1 回/,
  );
  expect(html.match(/<li>/g)).toHaveLength(2);
});
