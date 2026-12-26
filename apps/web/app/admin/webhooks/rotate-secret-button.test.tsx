// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import type { Webhook } from '../../../lib/api';

const rotateSecret = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', () => ({ browserApi: { admin: { webhooks: { rotateSecret } } } }));

import { RotateSecretButton } from './rotate-secret-button';
import { RotatedSecrets } from './rotated-secrets';

const webhook = { id: 'w-1', url: 'https://example.com/hook' } as Webhook;
const other = { id: 'w-2', url: 'https://example.com/other' } as Webhook;
const previousUntil = '2026-01-02T03:04:00+09:00';

let root: Root;
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <WithMessages>
        <RotatedSecrets>
          <RotateSecretButton webhook={webhook} />
          <RotateSecretButton webhook={other} />
        </RotatedSecrets>
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function rotate({ url } = webhook) {
  await act(async () =>
    document.querySelector<HTMLElement>(`button[aria-label^="${url} "]`)?.click(),
  );
  await act(async () =>
    document.querySelector<HTMLElement>('[role=alertdialog] button:last-of-type')?.click(),
  );
}

it('新しい値と、前の値を使える期限を、人にだけ見せ、エージェントから隠す', async () => {
  rotateSecret.mockResolvedValueOnce({ webhook, secret: 'whsec_2', previousUntil });
  await rotate();
  expect(rotateSecret).toHaveBeenCalledWith({ id: 'w-1' });
  const secret = [...document.querySelectorAll('code')].find((el) => el.textContent === 'whsec_2');
  const shown = secret?.closest('[data-agent-hidden]');
  expect(shown?.querySelector('time')?.dateTime).toBe(previousUntil);
});

it('応答が届かなければ、もう一度交換してもらう', async () => {
  rotateSecret.mockRejectedValueOnce(new TypeError('届かない'));
  await rotate();
  expect(document.querySelector('[role=alert]')?.textContent).toContain('もう一度交換してください');
});

// 前に見せた値は、もう最新ではない
it('もう一度交換して応答が届かなければ、前に見せた値を残さない', async () => {
  rotateSecret.mockResolvedValueOnce({ webhook, secret: 'whsec_2', previousUntil });
  await rotate();
  rotateSecret.mockRejectedValueOnce(new TypeError('届かない'));
  await rotate();
  expect(document.body.textContent).not.toContain('whsec_2');
});

// 値を受け取れるのは一度だけなので、写す前に消してはならない
it('続けてほかの送り先を交換しても、前に見せた値を残す', async () => {
  rotateSecret.mockResolvedValueOnce({ webhook, secret: 'whsec_2', previousUntil });
  await rotate();
  rotateSecret.mockResolvedValueOnce({ webhook: other, secret: 'whsec_3', previousUntil });
  await rotate(other);
  const shown = [...document.querySelectorAll('code')].map((el) => el.textContent);
  expect(shown).toEqual(['whsec_2', 'whsec_3']);
});
