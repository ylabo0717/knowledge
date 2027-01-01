// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { Activity, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
const update = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (original) => ({
  ...(await original<object>()),
  browserApi: { me: { update } },
}));

import { WelcomeForm } from './welcome-form';

let root: Root;
let finish: () => Promise<void>;
const replace = vi.fn();
const page = (shown = true) =>
  act(async () =>
    root.render(
      <WithMessages>
        <Activity mode={shown ? 'visible' : 'hidden'}>
          <WelcomeForm me={{ id: 'u', displayName: '山田', disabled: false }} next="/notes/n-1" />
        </Activity>
      </WithMessages>,
    ),
  );
const submit = () => act(async () => document.querySelector('form')?.requestSubmit());

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('location', { ...window.location, protocol: 'http:', replace });
  replace.mockReset();
  update.mockReset().mockReturnValue(
    new Promise((resolve) => {
      finish = () => act(async () => resolve({ displayName: '山田' }));
    }),
  );
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await page();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('保存処理が動き始めたら、表示名を入力・送信できる', () => {
  for (const selector of ['input[name="displayName"]', 'button[type="submit"]'])
    expect(document.querySelector(selector)?.matches(':enabled')).toBe(true);
});

it('表示名を保存できたら、開こうとしていたページへ移る', async () => {
  await submit();
  expect(update).toHaveBeenCalledExactlyOnceWith(
    { baseDisplayName: '山田', displayName: '山田' },
    { context: { writer: 'u' } },
  );
  await finish();
  expect(replace).toHaveBeenCalledExactlyOnceWith('/notes/n-1');
});

it('保存を待つ間にほかのページへ移っていたら、あとから飛ばさない', async () => {
  await submit();
  await page(false);
  await finish();
  expect(replace).not.toHaveBeenCalled();
});

it('ほかの画面で先に変えていたら、読み直すよう知らせて移らず、もう一度押しても、ほかの画面の変更を上書きしない', async () => {
  update.mockReset().mockRejectedValue(new ORPCError('CONFLICT', { defined: true, status: 409 }));
  await submit();
  expect(document.body.textContent).toContain(
    'ほかの画面で変更されました。ページを再読み込みしてください。',
  );
  await submit();
  expect(update).toHaveBeenCalledTimes(2);
  expect(update.mock.lastCall?.[0]).toMatchObject({ baseDisplayName: '山田' });
  expect(replace).not.toHaveBeenCalled();
});
