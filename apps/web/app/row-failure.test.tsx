// @vitest-environment jsdom

import { Activity, act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WithMessages } from '../i18n/testing';
import { Failure, RowFailure } from './failure-message';

it('行の操作の失敗の文は、出したときに 1 回だけ見える所まで送り、ほかのページから戻ったときは送らない', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
  const container = document.createElement('div');
  const root = createRoot(container);
  const show = (mode: 'visible' | 'hidden', failed = true) =>
    act(async () =>
      root.render(
        <WithMessages>
          <Activity mode={mode}>
            <Failure>開いたときから出ている文</Failure>
            {failed && <RowFailure>失効できませんでした。</RowFailure>}
          </Activity>
        </WithMessages>,
      ),
    );
  await show('visible', false);
  expect(scroll).not.toHaveBeenCalled();
  await show('visible');
  await show('hidden');
  await show('visible');
  expect(scroll.mock.contexts.map((element) => (element as Element).textContent)).toEqual([
    '失効できませんでした。',
  ]);
  expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
