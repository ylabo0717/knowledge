import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { RollupNotice } from './rollup-notice';

const show = (startedAt: string | null, pending = false) =>
  renderToStaticMarkup(
    <WithMessages>
      <RollupNotice startedAt={startedAt} pending={pending} />
    </WithMessages>,
  );
it('最後に成功した集計の開始時刻を日本時間で表示する', () => {
  expect(show('2026-11-28T15:10:00Z')).toContain(
    '2026/11/29 0:10 JST 時点の集計です。10 分ごとに更新されます。',
  );
  expect(show('2026-11-28T15:20:00Z')).toContain('2026/11/29 0:20 JST');
});
it('初回集計前にページを開いた時刻を集計時刻として使わない', () => {
  expect(show(null)).not.toContain('JST');
  expect(show(null)).toContain('集計時刻はまだ記録されていません');
});
it('集計待ちのノートがあるときだけ、その意味を添える', () => {
  expect(show(null)).not.toContain('集計待ち');
  expect(show(null, true)).toContain('集計待ち');
});
