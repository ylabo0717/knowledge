import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import { FixedPeriod, Periods, Tile } from './parts';

const range = { from: '2026-11-29', to: '2026-12-26' };
it('利用者の記録開始前の0に注意を添え、別に数えるノートには期間だけを出す', () => {
  const show = (since?: string) =>
    renderToStaticMarkup(
      <WithMessages>
        <FixedPeriod range={range} recordedSince={since} />
      </WithMessages>,
    );
  expect(show('2026-12-27')).toContain('実測値ではありません');
  expect(show()).toContain('2026/11/29〜12/26');
  expect(show()).not.toContain('記録なし');
});
it('今日を含む推移と終了した期間だけを使うテーマ別を区別する', () => {
  const show = (page: '/admin/usage' | '/admin/usage/notes', to: string) =>
    renderToStaticMarkup(
      <WithMessages>
        <Periods
          page={page}
          cutoff={range.to}
          view={{ unit: 'day' }}
          series={{ unit: 'day', previousTo: null, nextTo: null, points: [{ from: to, to }] }}
        />
      </WithMessages>,
    );
  expect(show('/admin/usage', '2026-12-27')).toContain('今日の分を含む');
  expect(show('/admin/usage', range.to)).not.toContain('今日の分を含む');
  expect(show('/admin/usage/notes', '2026-12-27')).toContain('終了した期間');
});

it('集計前は割合の説明も伏せて、記録があれば0を表示する', () => {
  const show = (missing: boolean) =>
    renderToStaticMarkup(
      <Tile label="利用" value={0} missing={missing}>
        0人
      </Tile>,
    );
  expect(show(true)).toContain('−');
  expect(show(true)).not.toContain('0人');
  expect(show(false)).toContain('0人');
});
