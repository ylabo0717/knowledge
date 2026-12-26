// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

const create = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', () => ({ browserApi: { admin: { webhooks: { create } } } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));

import { AddWebhook } from './add-webhook';
import { SecretNotices } from './secret-notices';

let root: Root;
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <WithMessages>
        <SecretNotices form={<AddWebhook />}>{null}</SecretNotices>
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function add() {
  const url = document.querySelector<HTMLInputElement>('input[name=url]');
  if (url) url.value = 'https://hook.example/knowledge';
  await act(async () => document.querySelector<HTMLButtonElement>('button[type=submit]')?.click());
}

it('足した送り先の署名を確かめる値は、人にだけ見せ、エージェントから隠す', async () => {
  create.mockImplementationOnce(async ({ url }) => ({ webhook: { url }, secret: 'whsec_1' }));
  await add();
  const secret = [...document.querySelectorAll('code')].find((el) => el.textContent === 'whsec_1');
  expect(secret?.closest('[data-agent-hidden]')).not.toBeNull();
});

// もう一度足すと、同じ送り先が 2 つになって二重に知らせる
it.each([
  [
    '応答が届かなければ、足せたかを一覧で確かめてもらう',
    new TypeError('届かない'),
    '追加できたかどうか',
  ],
  ['断られたら、直し方を出す', new ORPCError('BAD_REQUEST'), '追加できませんでした'],
])('%s', async (_, error, message) => {
  create.mockRejectedValueOnce(error);
  await add();
  expect(document.querySelector('[role=alert]')?.textContent).toContain(message);
});
