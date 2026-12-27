import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { RollupNotice } from './rollup-notice';

const show = (startedAt: string | null) =>
  renderToStaticMarkup(
    <WithMessages>
      <RollupNotice startedAt={startedAt} />
    </WithMessages>,
  );
it('最後に成功した集計の開始時刻を日本時間で表示する', () => {
  expect(show('2026-11-28T15:10:00Z')).toContain(
    '最後に成功した集計の開始時刻は 2026/11/29 0:10 JST です。',
  );
  expect(show('2026-11-28T15:20:00Z')).toContain('2026/11/29 0:20 JST');
});
it('初回集計前にページを開いた時刻を集計時刻として使わない', () => {
  expect(show(null)).not.toContain('JST');
  expect(show(null)).toContain('集計時刻はまだ記録されていません');
});
